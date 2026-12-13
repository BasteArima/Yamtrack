"""Small authenticated endpoints for the tier editor."""

import json
from functools import wraps

import requests
from django.apps import apps
from django.contrib.auth.decorators import login_not_required
from django.core import signing
from django.core.exceptions import ObjectDoesNotExist, PermissionDenied, ValidationError
from django.db import transaction
from django.http import FileResponse, Http404, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.urls import reverse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_POST

from app import config
from app.forms import get_form_class
from app.models import Item, Sources, Status
from app.providers import services
from users.social_access import participates

from . import assets, boards, posters, sharing
from .boards import check, text
from .limits import MAX_IMPORT, fast_link, limited, reserve
from .models import GuestLink, Picture, Snapshot, TierAsset, TierList

SALT = "tierlists.search"
GUEST_SALT = "tierlists.guest"
MAX_QUERY = 120
MAX_TICKET = 8000


def api(view):
    """Treat command input as an object, enforce POST and return clean errors."""

    @never_cache
    @require_POST
    @limited
    @wraps(view)
    def command(request, **kwargs):
        try:
            if request.content_type == "application/json":
                data = json.loads(request.body)
                check(isinstance(data, dict))
            else:
                data = request.POST
            return JsonResponse(view(request, data, **kwargs))
        except boards.StaleRevisionError:
            return JsonResponse(
                {"error": "Доска изменилась в другой вкладке."}, status=409
            )
        except ValidationError as exc:
            return JsonResponse({"error": exc.messages[0]}, status=400)
        except (ValueError, signing.BadSignature, RecursionError):
            return JsonResponse(
                {"error": "Обновите данные и повторите действие."}, status=400
            )
        except ObjectDoesNotExist as exc:
            raise Http404 from exc

    return command


def summary(board):
    """Include version and the canonical, prefix-aware editor URL."""
    return {
        "id": board.pk,
        "name": board.title,
        "type": board.kind,
        "revision": board.revision,
        "updated": board.updated,
        "url": reverse("tierlists:edit", args=[board.pk]),
    }


@login_not_required
@never_cache
@require_GET
@limited
def poster(request):
    """Resolve a signed guest hit or an item from the caller's own library."""
    ticket = request.GET.get("ticket", "")
    if ticket and len(ticket) <= MAX_TICKET:
        try:
            fields = signing.loads(ticket, salt=GUEST_SALT)
        except signing.BadSignature as exc:
            raise Http404 from exc
        image = fields["image"]
    elif request.user.is_authenticated:
        key = request.GET.get("key", "")
        if not boards.KEY.fullmatch(key) or not key.startswith("i"):
            raise Http404
        item = get_object_or_404(Item, pk=int(key[1:]))
        if not TierList.objects.filter(
            owner=request.user, items=item
        ).exists() and not boards.tracked_items(request.user, [item]):
            raise Http404
        image = item.image
    else:
        raise Http404
    return posters.poster_response(image)


def gallery(user):
    """Resolve poster metadata once across all visible previews."""
    result = []
    ids = set()
    for board in TierList.objects.filter(owner=user).order_by("-updated"):
        rows = [r for r in board.layout["rows"] if r["ids"]]
        ids.update(k for row in rows for k in row["ids"])
        result.append({**summary(board), "rows": rows or board.layout["rows"][:3]})
    items = Item.objects.in_bulk([int(k[1:]) for k in ids if k.startswith("i")])
    uploads = TierAsset.objects.filter(
        owner=user, pk__in=[int(k[1:]) for k in ids if k.startswith("a")]
    )
    cards = [boards.item_data(i) for i in items.values()]
    cards.extend(boards.asset_data(a) for a in uploads)
    return {
        "lists": result,
        "cards": [{k: c[k] for k in ("key", "title", "image")} for c in cards],
    }


def page(request, initial):
    """Bootstrap the editor without embedding executable user data."""
    initial.update(
        user=request.user.pk, base=reverse("tierlists:home"), types=boards.KINDS
    )
    modules = (
        "archive",
        "catalogue",
        "draft",
        "editor",
        "guest",
        "png",
        "search",
        "sharing",
        "ui",
        "uploads",
    )
    return render(
        request, "tierlists/index.html", {"initial": initial, "modules": modules}
    )


@never_cache
@require_GET
@limited
def home(request):
    """Full gallery and creation form."""
    custom = boards.lists_for(request.user).values("id", "name")
    return page(
        request,
        {
            **gallery(request.user),
            "sources": list(custom),
            "manageGuests": request.user.is_superuser,
        },
    )


@login_not_required
@never_cache
@require_GET
@limited
def guest(request):
    """Only serve the editor shell. Guest files never need a server endpoint."""
    return page(
        request,
        {
            "guest": True,
            "links": [],
            "account": request.user.get_username()
            if request.user.is_authenticated
            else "",
            "login": reverse("account_login"),
        },
    )


@login_not_required
@never_cache
@require_GET
@limited
def guest_access(request):
    """Validate a fragment supplied by the editor without setting a session flag."""
    return JsonResponse({"fast": bool(fast_link(request))})


@api
@transaction.atomic
def manage_guests(request, data):
    """Allow superusers to create, list and revoke their own guest links."""
    if not request.user.is_superuser:
        raise PermissionDenied
    links = GuestLink.objects.filter(issuer=request.user)
    action = data.get("action")
    if action == "create":
        reserve(request.user, GuestLink)
        GuestLink.objects.create(
            issuer=request.user, label=text(data.get("label", ""), 60)
        )
    elif action == "revoke":
        pk = data.get("id")
        check(type(pk) is int and 0 < pk < 2**63)
        links.get(pk=pk).delete()
    else:
        check(action == "list")
    base = reverse("tierlists:guest")
    return {
        "links": [
            {
                "id": link.pk,
                "name": link.label or f"Ссылка № {link.pk}",
                "url": f"{base}#fast={link.token.hex}",
                "created": link.created,
            }
            for link in links.order_by("-pk")
        ]
    }


def share_summary(snapshot):
    """Only the owner can list or revoke these links."""
    return {
        "name": snapshot.payload["name"],
        "copy": snapshot.can_copy,
        "url": reverse("tierlists:shared", args=[snapshot.token]),
        "token": str(snapshot.token),
        "bundle": snapshot.payload["bundle"],
        "profile": snapshot.on_profile,
        "created": snapshot.created,
    }


@never_cache
@require_GET
@limited
def edit(request, pk):
    """Retrieve a private draft and owned sources."""
    board = get_object_or_404(TierList, owner=request.user, pk=pk)
    draft = {**summary(board), "layout": board.layout}
    links = [share_summary(s) for s in board.snapshot_set.order_by("-created")]
    return page(
        request,
        {
            "board": draft,
            "cards": boards.library(request.user, board),
            "links": links,
            "canPublish": participates(request.user),
            "people": reverse("people"),
        },
    )


@never_cache
@require_GET
@limited
def refresh(request, pk):
    """Refresh suggestions without modifying the current board."""
    board = get_object_or_404(TierList, owner=request.user, pk=pk)
    if "type" in request.GET:
        kind = request.GET["type"]
        if kind not in boards.KINDS:
            raise Http404
        return JsonResponse({"cards": boards.search_library(request.user, kind)})
    return JsonResponse(
        {"revision": board.revision, "cards": boards.library(request.user, board)}
    )


@api
def create(request, data):
    """Create a board."""
    return summary(boards.create(request.user, data))


@api
def save(request, data, pk):
    """Commit a complete edit with optimistic concurrency control."""
    return summary(boards.update(request.user, pk, data))


@api
def fork(request, data, pk):
    """Recover the local version into a new private board."""
    return summary(boards.fork(request.user, pk, data))


@api
@transaction.atomic
def delete(request, data, pk):
    """Delete the board and revoke its links, retaining independent cards."""
    board = TierList.objects.select_for_update().get(owner=request.user, pk=pk)
    if board.revision != data.get("revision"):
        raise boards.StaleRevisionError
    board.delete()
    return {"deleted": True}


@api
def upload(request, data, pk=None):
    """Upload a card or edit the owner's copy."""
    asset = assets.edit_asset(request.user, data, request.FILES.get("image"), pk)
    return boards.asset_data(asset)


@never_cache
@require_GET
@limited
def dependencies(request, pk):
    """List only the owner's affected drafts before editing a shared asset."""
    asset = get_object_or_404(TierAsset, owner=request.user, pk=pk)
    boards = asset.tierlist_set.filter(owner=request.user).order_by("title")
    return JsonResponse({"titles": list(boards.values_list("title", flat=True))})


@api
@transaction.atomic
def remove_asset(request, _data, pk):
    """Never silently break another board by deleting its image."""
    asset = TierAsset.objects.select_for_update().get(owner=request.user, pk=pk)
    if asset.tierlist_set.exists():
        message = "Сначала уберите карточку из всех досок."
        raise ValidationError(message)
    asset.delete()
    return {"deleted": True}


def image_response(queryset, request):
    """Deliver one private, non-cacheable raster."""
    field = "full" if request.GET.get("full") else "thumb"
    binary = queryset.values_list(field, flat=True).first()
    if binary is None:
        raise Http404
    return HttpResponse(bytes(binary), content_type="image/webp")


@never_cache
@require_GET
@limited
def export(request):
    """Download a private selection without creating a share token."""
    try:
        keys = boards.keys(request.GET.getlist("card"))
        archive = assets.export_cards(request.user, keys)
    except ValidationError:
        return JsonResponse(
            {"error": "Выберите от 1 до 100 доступных карточек."}, status=400
        )
    return FileResponse(
        archive,
        as_attachment=True,
        filename="yamtrack-cards.zip",
        content_type="application/zip",
    )


@never_cache
@require_GET
@limited
def picture(request, pk):
    """Scope thumbnail and full-size requests to the asset owner."""
    return image_response(
        Picture.objects.filter(tierasset__owner=request.user, tierasset__pk=pk), request
    )


@never_cache
@require_GET
@limited
def quick(request):
    """Look up titles in the caller's own collection, including custom items."""
    kind = request.GET.get("type")
    query = request.GET.get("q", "").strip()
    if (
        kind not in request.user.get_enabled_media_types()
        or not 1 <= len(query) <= MAX_QUERY
    ):
        return JsonResponse({"cards": []})
    tracked = (
        apps.get_model("app", kind).objects.filter(user=request.user).values("item_id")
    )
    items = list(
        Item.objects.filter(pk__in=tracked, title__icontains=query).order_by(
            "title", "pk"
        )[:6]
    )
    rows = boards.tracked(request.user, kind, ids=[item.pk for item in items])
    return JsonResponse(
        {"cards": [boards.item_data(item, rows.get(item.pk)) for item in items]}
    )


@never_cache
@require_GET
@limited
def search(request):
    """Sign genuine provider results, never let a client set arbitrary Item URLs."""
    return catalogue(request, public=False)


@login_not_required
@never_cache
@require_GET
@limited
def guest_search(request):
    """Search the public catalogue without consulting anyone's library."""
    return catalogue(request, public=True)


def catalogue(request, *, public):
    """Return a bounded subset of provider metadata with scoped signatures."""
    kind = request.GET.get("type")
    query = request.GET.get("q", "").strip()
    if kind not in boards.KINDS or kind == "season" or not 1 <= len(query) <= MAX_QUERY:
        return JsonResponse({"cards": []})
    source = config.get_default_source_name(kind).value
    if not query.isprintable() or (
        source == Sources.IGDB and ('"' in query or "\\" in query)
    ):
        return JsonResponse(
            {"error": "Уберите кавычки и специальные символы."}, status=400
        )
    if public and source == Sources.ANILIST:
        return JsonResponse({"error": "Этот каталог доступен после входа."}, status=403)
    try:
        results = services.search(
            kind,
            query,
            1,
            source,
            show_adult_titles=False if public else request.user.show_adult_titles,
        )
    except (services.ProviderAPIError, requests.RequestException, ValueError, KeyError):
        return JsonResponse({"error": "Каталог временно недоступен."}, status=502)
    cards = []
    for row in results.get("results", [])[:10]:
        ident = str(row.get("media_id") or "")
        if (
            not ident
            or len(ident) > Item._meta.get_field("media_id").max_length
            or "/" in ident
        ):
            continue
        fields = {
            "source": source,
            "media_type": kind,
            "media_id": ident,
            "title": str(row.get("title") or ident)[:500],
            "image": str(row.get("image") or ""),
        }
        if len(fields["image"]) > Item._meta.get_field("image").max_length:
            fields["image"] = ""
        card = boards.item_data(Item(**fields))
        card["year"] = row.get("release_year") or ""
        if public:
            card.pop("link")
            card.pop("key")
            card["ticket"] = signing.dumps(fields, salt=GUEST_SALT, compress=True)
        else:
            card["ticket"] = signing.dumps([request.user.pk, fields], salt=SALT)
        cards.append(card)
    return JsonResponse({"cards": cards})


def resolve_item(fields):
    """Only call with verified provider fields."""
    item, _ = Item.objects.get_or_create(
        source=fields["source"],
        media_type=fields["media_type"],
        media_id=fields["media_id"],
        defaults={"title": fields["title"], "image": fields["image"]},
    )
    item.ensure_poster_cached()
    return item


@api
@transaction.atomic
def pick(request, data, pk):
    """Resolve a signed search hit without creating tracking records."""
    board = TierList.objects.select_for_update().get(pk=pk, owner=request.user)
    uid, fields = signing.loads(text(data.get("ticket"), 8000), salt=SALT, max_age=3600)
    check(uid == request.user.pk and fields["source"] != Sources.MANUAL)
    check(fields["media_type"] in boards.KINDS)
    item = resolve_item(fields)
    board.items.add(item)
    return boards.item_data(
        item, boards.tracked(request.user, item.media_type, ids=[item.pk]).get(item.pk)
    )


@api
@transaction.atomic
def transfer(request, data):
    """Import one local draft without adding tracking records or trusting local ids."""
    user = request.user
    layout = boards.clean_layout(data.get("layout"))
    refs = data.get("refs")
    keys = boards.references(layout)
    check(not layout["excluded"] and len(keys) <= MAX_IMPORT)
    check(isinstance(refs, dict) and set(keys) == set(refs))
    reserve(user, TierList)
    mapped = {}
    items = set()
    uploads = set()
    for key in keys:
        value = text(refs[key], 8000)
        if key.startswith("i"):
            fields = signing.loads(value, salt=GUEST_SALT)
            item = resolve_item(fields)
            check(item.pk not in items)
            items.add(item.pk)
            mapped[key] = f"i{item.pk}"
        else:
            check(boards.KEY.fullmatch(value) and value.startswith("a"))
            asset = TierAsset.objects.select_for_update().get(
                owner=user, pk=int(value[1:])
            )
            if asset.pk in uploads:
                reserve(user, TierAsset)
                asset.pk = None
                asset.save(force_insert=True)
            uploads.add(asset.pk)
            mapped[key] = f"a{asset.pk}"
    for row in layout["rows"]:
        row["ids"] = [mapped[k] for k in row["ids"]]
    layout.update(
        added=[mapped[k] for k in layout["added"]],
        statuses=[],
        live=False,
        ratings=False,
        query="",
    )
    board = TierList.objects.create(
        owner=user,
        kind="mixed",
        title=text(data.get("name"), 100, required=True),
        layout=layout,
    )
    board.items.add(*items)
    board.assets.set(uploads)
    return summary(board)


@api
@transaction.atomic
def track(request, data, pk):
    """Start tracking only on explicit request. Never change existing entries."""
    key = text(data.get("key"), 18)
    check(boards.KEY.fullmatch(key) and key.startswith("i"))
    board = TierList.objects.get(owner=request.user, pk=pk)
    item = board.items.select_for_update().get(pk=int(key[1:]))
    check(item.media_type in boards.KINDS)
    form_class = get_form_class(item.media_type)
    model = form_class._meta.model
    if model.objects.filter(user=request.user, item=item).exists():
        message = "Уже в библиотеке. Обновите страницу для получения текущей оценки."
        raise ValidationError(message)
    check(data.get("status") in Status.values)
    fields = {
        "media_id": item.media_id,
        "media_type": item.media_type,
        "source": item.source,
        "season_number": item.season_number,
        "progress": "0",
        "score": text(data.get("score", ""), 5),
        "status": data["status"],
    }
    form = form_class(fields, instance=model(user=request.user, item=item))
    if not form.is_valid():
        raise ValidationError(next(iter(form.errors.values()))[0])
    entry = form.save()
    return {"status": entry.status, "score": entry.score}


@api
def share(request, data, pk):
    """Publish a version or a reusable set, with explicit import permission."""
    return share_summary(sharing.publish(request.user, pk, data))


@api
def revoke(request, _data, token):
    """Revoke this link and its protected image URLs."""
    Snapshot.objects.get(token=token, board__owner=request.user).delete()
    return {"deleted": True}


@login_not_required
@never_cache
@require_GET
@limited
def shared(request, token):
    """Render a read-only link without disclosing the owner's private catalogue."""
    snapshot = visible_snapshot(request, token)
    targets = []
    if request.user.is_authenticated:
        targets = list(
            TierList.objects.filter(owner=request.user).values("id", "title")
        )
    response = page(
        request, {"shared": sharing.presentation(snapshot), "targets": targets}
    )
    response["Referrer-Policy"] = "no-referrer"
    response["X-Robots-Tag"] = "noindex, nofollow"
    return response


@login_not_required
@never_cache
@require_GET
@limited
def shared_picture(request, token, pk):
    """Authorize only the images in this frozen snapshot."""
    snapshot = visible_snapshot(request, token)
    return image_response(snapshot.pictures.filter(pk=pk), request)


def visible_snapshot(request, token):
    """Keep unknown and inaccessible versions indistinguishable."""
    try:
        return sharing.accessible(token, request.user)
    except Snapshot.DoesNotExist as exc:
        raise Http404 from exc


@never_cache
@require_GET
@limited
def compare(request, token, pk):
    """Never allow a visitor to compare against someone else's private draft."""
    snapshot = visible_snapshot(request, token)
    board = get_object_or_404(TierList, owner=request.user, pk=pk)
    if snapshot.payload["bundle"]:
        raise Http404
    return JsonResponse(sharing.comparison(snapshot, board))


@api
def copy(request, data, token):
    """Save selected cards or create a private remix."""
    board = sharing.import_cards(request.user, token, data)
    return summary(board) if board else {"url": reverse("tierlists:home")}
