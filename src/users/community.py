"""Opt-in profiles and a feed of additions and completions in visible categories."""

from collections import Counter, defaultdict

from django.apps import apps
from django.contrib.auth.decorators import login_not_required
from django.core.exceptions import PermissionDenied
from django.db.models import Case, F, When
from django.http import Http404, HttpResponseBadRequest
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET, require_http_methods

from app.models import Item, Sources, Status
from tierlists.boards import item_link
from tierlists.limits import limited
from tierlists.models import Snapshot
from users.models import User
from users.social_access import published_to, visible

FEED_SIZE = 18


def records(kind, owners):
    """Use stored dates only. Series and season progress is computed separately."""
    model = apps.get_model("app", kind)
    entries = model.objects.filter(user_id__in=owners).exclude(
        item__source=Sources.MANUAL
    )
    if kind in ("tv", "season"):
        return entries.annotate(event_at=F("created_at"))
    return entries.annotate(
        event_at=Case(
            When(status=Status.COMPLETED, end_date__isnull=False, then=F("end_date")),
            default=F("created_at"),
        )
    )


def activity(people, viewer):
    """One bounded query per category, independent of the number of people."""
    groups = defaultdict(list)
    by_id = {}
    for person in people:
        by_id[person.pk] = person
        for kind in person.get_enabled_media_types(viewer=viewer):
            groups[kind].append(person.pk)
    events = []
    for kind, owners in groups.items():
        entries = (
            records(kind, owners)
            .filter(event_at__lte=timezone.now())
            .select_related("item")
            .order_by("-event_at", "-pk")[:FEED_SIZE]
        )
        for entry in entries:
            completed = (
                kind not in ("tv", "season")
                and entry.status == Status.COMPLETED
                and entry.end_date is not None
            )
            events.append(
                {
                    "person": by_id[entry.user_id],
                    "date": entry.event_at,
                    "title": str(entry.item),
                    "kind": kind,
                    "image": entry.item.image_url,
                    "link": item_link(entry.item) if viewer.is_authenticated else "",
                    "completed": completed,
                    "score": entry.score,
                }
            )
    return sorted(events, key=lambda e: e["date"], reverse=True)[:FEED_SIZE]


def statistics(person, viewer):
    """Keep the most recent rating per title, including real zero scores."""
    categories = {}
    scores = {}
    mine = {}
    compare = viewer.is_authenticated and viewer.pk != person.pk
    for kind in person.get_enabled_media_types(viewer=viewer):
        rows = (
            records(kind, [person.pk])
            .order_by("created_at", "pk")
            .values_list("item_id", "score")
        )
        titles = dict(rows)
        if titles:
            categories[kind] = len(titles)
            scores.update({k: v for k, v in titles.items() if v is not None})
            if compare and kind in viewer.get_enabled_media_types():
                mine.update(
                    records(kind, [viewer.pk])
                    .order_by("created_at", "pk")
                    .values_list("item_id", "score")
                )
    pairs = {
        k: (score, mine[k]) for k, score in scores.items() if mine.get(k) is not None
    }
    largest_gaps = sorted(pairs, key=lambda k: abs(scores[k] - mine[k]), reverse=True)[
        :5
    ]
    items = Item.objects.in_bulk(largest_gaps)
    counts = Counter(int(s) for s in scores.values())
    return {
        "categories": categories,
        "largest": max(categories.values(), default=1),
        "total": sum(categories.values()),
        "rated": len(scores),
        "mean": sum(scores.values()) / len(scores) if scores else None,
        "histogram": [(n, counts[n]) for n in range(11)],
        "peak": max(counts.values(), default=1),
        "compare": compare,
        "overlap": len(pairs),
        "distance": sum(abs(a - b) for a, b in pairs.values()) / len(pairs)
        if pairs
        else None,
        "examples": [
            (str(items[k]), item_link(items[k]), scores[k], mine[k])
            for k in largest_gaps
            if k in items
        ],
    }


@never_cache
@require_http_methods(["GET", "POST"])
@limited
def people(request):
    """Show participating members and manage only the caller's own profile."""
    person = request.user
    if request.method == "POST":
        if person.is_demo:
            raise PermissionDenied
        audience = request.POST.get("audience")
        bio = request.POST.get("bio", "").strip()
        if (
            audience not in ("private", "members", "public")
            or len(bio) > User._meta.get_field("social_bio").max_length
        ):
            return HttpResponseBadRequest()
        if not person.is_public and audience != "private":
            return HttpResponseBadRequest()
        person.social_audience = audience
        person.social_bio = bio
        person.save(update_fields=["social_audience", "social_bio"])
        return redirect("social_profile", pk=person.pk)
    members = list(
        User.objects.filter(
            is_active=True, is_public=True, social_audience__in=("public", "members")
        ).order_by("username")
    )
    return render(
        request,
        "users/people.html",
        {
            "members": members,
            "events": activity(members, person),
        },
    )


@login_not_required
@never_cache
@require_GET
@limited
def profile(request, pk):
    """Do not reveal the existence of a private profile."""
    person = get_object_or_404(User, pk=pk, is_active=True)
    viewer = request.user
    if not visible(person, viewer):
        raise Http404
    versions = Snapshot.objects.filter(board__owner=person, on_profile=True).order_by(
        "-created"
    )
    boards = [
        {
            "name": s.payload["name"],
            "token": s.token,
            "count": len(s.payload["cards"]),
            "colors": [r["color"] for r in s.payload["rows"][:8]],
        }
        for s in versions
        if published_to(person, viewer, s.payload)
    ]
    response = render(
        request,
        "users/social_profile.html",
        {
            "person": person,
            "own": person.pk == viewer.pk,
            "events": activity([person], viewer),
            "boards": boards,
            **statistics(person, viewer),
        },
    )
    response["X-Robots-Tag"] = "noindex, nofollow"
    response["Referrer-Policy"] = "no-referrer"
    return response
