"""Explicit link sharing: freeze public fields and copy without sharing ownership."""

from django.core.exceptions import ValidationError
from django.db import transaction
from django.urls import reverse

from app.models import Item, Sources
from users.social_access import participates, published_to

from .boards import asset_data, check, clean_layout, item_data, keys, references, text
from .limits import MAX_ASSETS, MAX_IMPORT, MAX_SHARED, check_storage, reserve
from .models import Snapshot, TierAsset, TierList


def public_card(item):
    """Never include the owner's score, status, progress or manual details URL."""
    card = item_data(item)
    if item.source == Sources.MANUAL:
        card["link"] = ""
    return card


@transaction.atomic
def publish(user, pk, data):
    """Build a snapshot of ranked rows or an unranked selection of uploads."""
    board = TierList.objects.select_for_update().get(owner=user, pk=pk)
    check(board.revision == data.get("revision"))
    bundle = data.get("bundle") is True
    layout = board.layout
    rows = layout["rows"]
    if bundle:
        selected = keys(data.get("keys"))
        check(all(k.startswith("a") for k in selected))
        rows = [{"name": "✦", "color": "#a5b4fc", "ids": selected}]
    ranked = [key for row in rows for key in row["ids"]]
    if not ranked:
        message = "Выберите хотя бы одну карточку."
        raise ValidationError(message)
    if len(ranked) > MAX_SHARED:
        message = f"Одна ссылка может содержать до {MAX_SHARED} карточек."
        raise ValidationError(message)
    on_profile = data.get("profile") is True
    if on_profile:
        check(not bundle and participates(user))
        Snapshot.objects.filter(board=board, on_profile=True).delete()
    reserve(user, Snapshot)
    asset_ids = [int(k[1:]) for k in ranked if k.startswith("a")]
    assets = TierAsset.objects.filter(owner=user, pk__in=asset_ids)
    cards = {}
    pictures = set()
    for asset in assets:
        card = asset_data(asset)
        del card["image"], card["uses"]
        card["picture"] = asset.picture_id
        pictures.add(asset.picture_id)
        cards[card["key"]] = card
    if not bundle:
        for item in board.items.filter(
            pk__in=[int(k[1:]) for k in ranked if k.startswith("i")]
        ):
            cards[f"i{item.pk}"] = public_card(item)
    check(len(cards) == len(ranked))
    payload = {
        "name": text(data.get("name"), 100, required=True) if bundle else board.title,
        "type": "custom" if bundle else board.kind,
        "rows": rows,
        "cards": cards,
        "fit": layout["fit"],
        "ratio": layout["ratio"],
        "bundle": bundle,
    }
    snapshot = Snapshot.objects.create(
        board=board,
        payload=payload,
        can_copy=data.get("copy") is True,
        on_profile=on_profile,
    )
    snapshot.pictures.set(pictures)
    return snapshot


def accessible(token, viewer, *, copying=False):
    """Recheck visibility on every route, including direct links and imports."""
    versions = Snapshot.objects.select_related("board__owner")
    if copying:
        versions = versions.select_for_update().filter(can_copy=True)
    snapshot = versions.get(token=token)
    if snapshot.on_profile and not published_to(
        snapshot.board.owner, viewer, snapshot.payload
    ):
        raise Snapshot.DoesNotExist
    return snapshot


def presentation(snapshot):
    """Resolve URLs against the snapshot instead of the owner's upload endpoint."""
    data = snapshot.payload
    for card in data["cards"].values():
        if "picture" in card:
            card["image"] = reverse(
                "tierlists:shared_picture", args=[snapshot.token, card.pop("picture")]
            )
    return {**data, "copy": snapshot.can_copy, "token": str(snapshot.token)}


def copy_asset(user, card):
    """Reuse exact imports. Keep different captions or edited records independent."""
    fields = {
        "owner": user,
        "picture_id": card["picture"],
        "title": card["title"],
        "kind": card["type"],
        "link": card["link"],
        "description": card["description"],
    }
    asset = TierAsset.objects.filter(**fields).first() or TierAsset.objects.create(
        **fields
    )
    return f"a{asset.pk}"


def resolve_selection(user, data, selected, source):
    """Enforce import limits and map copied uploads to their new keys."""
    if len(selected) > MAX_IMPORT:
        message = f"Выберите до {MAX_IMPORT} карточек за один раз."
        raise ValidationError(message)
    if not data.get("target"):
        reserve(user, TierList)
    if any(k.startswith("a") for k in selected):
        reserve(user, TierAsset)
    mapped = {}
    for key in selected:
        card = source["cards"][key]
        if "picture" in card:
            mapped[key] = copy_asset(user, card)
        else:
            check(card["source"] != Sources.MANUAL)
            mapped[key] = key
    if any(k.startswith("a") for k in selected):
        check_storage(user)
    if TierAsset.objects.filter(owner=user).count() > MAX_ASSETS:
        message = f"Лимит личной коллекции — {MAX_ASSETS} карточек."
        raise ValidationError(message)
    return mapped


@transaction.atomic
def import_cards(user, token, data):
    """Copy an allowed selection into a private, independently editable board."""
    snapshot = accessible(token, user, copying=True)
    source = snapshot.payload
    selected = keys(data.get("keys"))
    check(selected and all(k in source["cards"] for k in selected))
    mapped = resolve_selection(user, data, selected, source)
    target = data.get("target")
    if target == "assets":
        check(all(k.startswith("a") for k in selected))
        return None
    if target:
        check(isinstance(target, int) and 0 < target < 2**63)
        board = TierList.objects.select_for_update().get(owner=user, pk=target)
        doc = board.layout
        doc["excluded"] = [k for k in doc["excluded"] if k not in mapped.values()]
        present = set(references(doc))
        doc["added"].extend(
            k for k in dict.fromkeys(mapped.values()) if k not in present
        )
        board.revision += 1
    else:
        rows = (
            source["rows"]
            if not source["bundle"]
            else [
                {"name": n, "color": c, "ids": []}
                for n, c in zip(
                    "SABCD",
                    ["#fa8789", "#ffb573", "#f9d776", "#86d8ac", "#86b7f4"],
                    strict=True,
                )
            ]
        )
        copy_positions = data.get("positions") is True and not source["bundle"]
        # Two uploads with identical image and metadata resolve to one copy.
        # Preserve its first ranked position regardless of selection order.
        remaining = set(mapped.values())
        ranked_rows = []
        for row in rows:
            ids = []
            if copy_positions:
                for key in row["ids"]:
                    if mapped.get(key) in remaining:
                        ids.append(mapped[key])
                        remaining.remove(mapped[key])
            ranked_rows.append({**row, "ids": ids})
        doc = {
            "rows": ranked_rows,
            "added": [] if copy_positions else list(dict.fromkeys(mapped.values())),
            "ratio": source["ratio"],
            "fit": source["fit"],
            "statuses": [],
        }
        board = TierList(owner=user, title=source["name"], kind=source["type"])
    board.layout = clean_layout(doc)
    board.save()
    item_ids = [int(k[1:]) for k in mapped.values() if k.startswith("i")]
    check(Item.objects.filter(pk__in=item_ids).count() == len(item_ids))
    board.items.add(*item_ids)
    board.assets.add(*(int(k[1:]) for k in mapped.values() if k.startswith("a")))
    return board


def positions(rows, pictures):
    """Match catalogue IDs and actual copies, never titles or lookalike covers."""
    result = {}
    for index, row in enumerate(rows):
        for key in row["ids"]:
            identity = key if key.startswith("i") else pictures.get(key)
            if identity is not None:
                result.setdefault(
                    identity, (key, index, {"name": row["name"], "color": row["color"]})
                )
    return result


def comparison(snapshot, board):
    """Compare relative row ranks, with no inferred score for a one-row scale."""
    source = snapshot.payload
    their_rows = source["rows"]
    my_rows = board.layout["rows"]
    theirs = positions(
        their_rows, {k: c.get("picture") for k, c in source["cards"].items()}
    )
    mine = positions(
        my_rows,
        {
            f"a{pk}": picture
            for pk, picture in board.assets.values_list("pk", "picture_id")
        },
    )
    common = []
    comparable = min(len(my_rows), len(their_rows)) > 1
    for identity, (key, index, label) in theirs.items():
        if identity not in mine:
            continue
        _, other, own_label = mine[identity]
        gap = (
            abs(index / (len(their_rows) - 1) - other / (len(my_rows) - 1))
            if comparable
            else 0
        )
        common.append({"key": key, "theirs": label, "mine": own_label, "gap": gap})
    common.sort(key=lambda pair: pair["gap"], reverse=True)
    percent = None
    if common and comparable:
        percent = round(100 * (1 - sum(row["gap"] for row in common) / len(common)))
    return {
        "common": common,
        "mineOnly": len(mine) - len(common),
        "theirOnly": len(theirs) - len(common),
        "percent": percent,
        "name": board.title,
    }
