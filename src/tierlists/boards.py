"""Domain rules for versioned tier lists and library suggestions."""

import re
from collections import defaultdict
from itertools import chain

from django.apps import apps
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Q
from django.urls import reverse
from django.utils.text import slugify

from app.models import Item, MediaTypes, Status
from lists.models import CustomList

from .limits import reserve
from .models import TierAsset, TierList

KINDS = [v for v in MediaTypes.values if v != MediaTypes.EPISODE]
TYPES = [*KINDS, "mixed", "custom"]
MAX_ROWS = 32
MAX_CARDS = 15000
KEY = re.compile(r"[ia][1-9][0-9]{0,16}")


class StaleRevisionError(Exception):
    """The client edited a stale revision of the board."""


def check(condition):
    """Reject malformed input before using it for queries or storage."""
    if not condition:
        message = "Некорректные данные тир-листа."
        raise ValidationError(message)


def text(value, limit, *, required=False):
    """Validate a plain text field."""
    check(isinstance(value, str) and len(value) <= limit and "\0" not in value)
    value = value.strip()
    check(value or not required)
    return value


def keys(values):
    """Validate ordered, unique item or asset references."""
    check(isinstance(values, list) and len(values) <= MAX_CARDS)
    check(all(isinstance(x, str) and KEY.fullmatch(x) for x in values))
    check(len(set(values)) == len(values))
    return values


def clean_layout(raw):
    """Whitelist the stored document and reject a card occupying two places."""
    check(isinstance(raw, dict))
    rows = raw.get("rows")
    check(isinstance(rows, list) and 1 <= len(rows) <= MAX_ROWS)
    cleaned = []
    for row in rows:
        check(isinstance(row, dict))
        color = text(row.get("color"), 7)
        check(re.fullmatch(r"#[a-fA-F0-9]{6}", color))
        cleaned.append(
            {
                "name": text(row.get("name"), 32, required=True),
                "color": color,
                "ids": keys(row.get("ids")),
            }
        )
    added = keys(raw.get("added", []))
    excluded = keys(raw.get("excluded", []))
    keys([*chain.from_iterable(r["ids"] for r in cleaned), *added, *excluded])
    statuses = raw.get("statuses")
    check(isinstance(statuses, list) and all(s in Status.values for s in statuses))
    check(raw.get("ratio") in ("portrait", "square", "wide"))
    check(raw.get("fit") in ("cover", "contain"))
    return {
        "rows": cleaned,
        "added": added,
        "excluded": excluded,
        "live": raw.get("live") is True,
        "statuses": statuses,
        "ratio": raw["ratio"],
        "fit": raw["fit"],
        "ratings": raw.get("ratings") is True,
        "query": text(raw.get("query", ""), 200),
    }


def references(layout):
    """All explicit references, including exclusions retained across refreshes."""
    return [
        *chain.from_iterable(r["ids"] for r in layout["rows"]),
        *layout["added"],
        *layout["excluded"],
    ]


def tracked(user, kind, *, ids=None):
    """Collect the latest entry per title without running progress properties."""
    result = {}
    kinds = KINDS if kind in ("mixed", "custom") else [kind]
    for media_type in kinds:
        model = apps.get_model("app", media_type)
        fields = ["item_id", "status", "score", "created_at"]
        if media_type not in ("tv", "season"):
            fields.extend(["end_date", "progress"])
        entries = model.objects.filter(user=user)
        if ids is not None:
            entries = entries.filter(item_id__in=ids)
        entries = entries.order_by("-created_at", "-pk").values(*fields)
        for record in entries:
            result.setdefault(record["item_id"], record)
    return result


def lists_for(user):
    """Only allow owners and explicit collaborators as importers."""
    return CustomList.objects.filter(Q(owner=user) | Q(collaborators=user)).distinct()


def item_link(item):
    """Use the native details page and support installations under a prefix."""
    args = [item.source, item.media_id, slugify(item.title) or "title"]
    if item.media_type == MediaTypes.SEASON:
        return reverse("season_details", args=[*args, item.season_number])
    return reverse("media_details", args=[item.source, item.media_type, *args[1:]])


def item_data(item, record=None):
    """Keep library-specific data separate from public metadata."""
    card = {
        "key": f"i{item.pk}",
        "title": str(item),
        "type": item.media_type,
        "image": item.image_url,
        "link": item_link(item),
        "source": item.source,
        "mediaId": item.media_id,
    }
    if record:
        card.update(
            status=record["status"],
            score=record["score"],
            date=record.get("end_date"),
            progress=record.get("progress"),
        )
    return card


def asset_data(asset):
    """Send only a protected image URL and the owner's metadata."""
    return {
        "key": f"a{asset.pk}",
        "title": asset.title,
        "type": asset.kind,
        "description": asset.description,
        "link": asset.link,
        "image": reverse("tierlists:picture", args=[asset.pk]),
        "source": "upload",
        "uses": getattr(asset, "uses", 0),
    }


def tracked_items(user, items):
    """Resolve the user's own metadata for specific titles across categories."""
    groups = defaultdict(list)
    for item in items:
        if item.media_type in KINDS:
            groups[item.media_type].append(item.pk)
    records = {}
    for kind, ids in groups.items():
        records.update(tracked(user, kind, ids=ids))
    return records


def search_library(user, kind):
    """Load another category on demand, separate from the board's live pool."""
    records = tracked(user, kind)
    items = Item.objects.in_bulk(records)
    return [item_data(items[i], record) for i, record in records.items() if i in items]


def library(user, board):
    """Provide suggestions plus any retained references from older edits."""
    records = tracked(user, board.kind)
    ids = set(records) | set(board.items.values_list("pk", flat=True))
    items = Item.objects.in_bulk(sorted(ids))
    if board.kind in KINDS:
        records.update(
            tracked_items(
                user, (item for item in items.values() if item.media_type != board.kind)
            )
        )
    assets = TierAsset.objects.filter(owner=user).order_by("-pk")
    return [
        *[item_data(items[i], record) for i, record in records.items() if i in items],
        *[item_data(item) for pk, item in items.items() if pk not in records],
        *[asset_data(a) for a in assets],
    ]


def attach(board, layout, *, source=None):
    """Validate card access, retaining references when a tracked item is dropped."""
    refs = references(layout)
    assets = {int(x[1:]) for x in refs if x.startswith("a")}
    items = {int(x[1:]) for x in refs if x.startswith("i")}
    check(
        TierAsset.objects.filter(owner=board.owner, pk__in=assets).count()
        == len(assets)
    )
    known = set((source or board).items.values_list("pk", flat=True))
    if items - known:
        # A manual selection may be from any of the owner's libraries.
        new = Item.objects.filter(pk__in=items - known).only("pk", "media_type")
        check((items - known).issubset(tracked_items(board.owner, new)))
    # Keep previously authorized provider hits so redo works after an undo.
    if items:
        board.items.add(*(items if source else items - known))
    board.assets.set(assets)


def initial_pool(board, source):
    """Freeze a selection or copy a custom list, not the user's ratings."""
    layout = board.layout
    if source == "empty":
        layout["live"] = False
        return []
    if source == "library":
        if layout["live"]:
            return []
        rows = tracked(board.owner, board.kind)
        ids = [i for i, r in rows.items() if r["status"] in layout["statuses"]]
        if layout["query"]:
            ids = Item.objects.filter(
                pk__in=ids, title__icontains=layout["query"]
            ).values_list("pk", flat=True)
        return list(ids)
    check(isinstance(source, int) and 0 < source < 2**63)
    custom = lists_for(board.owner).filter(pk=source).first()
    check(custom)
    layout["live"] = False
    types = KINDS if board.kind == "mixed" else [board.kind]
    return list(custom.items.filter(media_type__in=types).values_list("pk", flat=True))


@transaction.atomic
def create(user, data):
    """Create a private board using server-authorized membership."""
    check(data.get("type") in TYPES)
    doc = clean_layout(data.get("layout"))
    check(not references(doc))
    reserve(user, TierList)
    board = TierList.objects.create(
        owner=user,
        kind=data["type"],
        title=text(data.get("name"), 100, required=True),
        layout=doc,
    )
    ids = initial_pool(board, data.get("source", "library"))
    doc["added"] = keys([f"i{i}" for i in ids])
    board.items.add(*ids)
    board.save(update_fields=["layout"])
    return board


@transaction.atomic
def fork(user, pk, data):
    """Recover a conflicting draft without overwriting the server version."""
    source = TierList.objects.select_for_update().get(owner=user, pk=pk)
    doc = clean_layout(data.get("layout"))
    title = text(data.get("name"), 100, required=True)
    reserve(user, TierList)
    board = TierList.objects.create(
        owner=user, kind=source.kind, title=f"{title[:92]} · копия", layout=doc
    )
    attach(board, doc, source=source)
    return board


@transaction.atomic
def update(user, pk, data):
    """Lock per board and reject stale edits before changing any relationships."""
    board = TierList.objects.select_for_update().get(owner=user, pk=pk)
    if board.revision != data.get("revision"):
        raise StaleRevisionError
    doc = clean_layout(data.get("layout"))
    attach(board, doc)
    board.layout = doc
    board.title = text(data.get("name"), 100, required=True)
    board.revision += 1
    board.save()
    return board
