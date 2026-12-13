"""Private image ingestion. Originals and EXIF metadata are not retained."""

import hashlib
import json
from io import BytesIO
from tempfile import SpooledTemporaryFile
from zipfile import ZipFile

from django.core.exceptions import ValidationError
from django.core.validators import URLValidator
from django.db import transaction
from django.db.models import Case, Count, When
from django.utils.text import slugify
from PIL import Image, ImageOps

from .boards import KINDS, check, text
from .limits import check_storage, reserve
from .models import Picture, TierAsset, release_pictures

MAX_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 24_000_000
MAX_EXPORT = 100


def export_cards(user, keys):
    """Write only the owner's selected full WebPs and portable metadata."""
    check(0 < len(keys) <= MAX_EXPORT and all(k.startswith("a") for k in keys))
    ids = [int(k[1:]) for k in keys]
    position = Case(*(When(pk=pk, then=i) for i, pk in enumerate(ids)))
    cards = (
        TierAsset.objects.filter(owner=user, pk__in=ids)
        .select_related("picture")
        .defer("picture__thumb")
        .order_by(position)
    )
    manifest = []
    # FileResponse owns the open stream and closes it after sending the body.
    archive = SpooledTemporaryFile(max_size=8 * 1024 * 1024, mode="w+b")  # noqa: SIM115
    try:
        with ZipFile(archive, "w") as bundle:
            for index, card in enumerate(cards.iterator(chunk_size=4), 1):
                name = slugify(card.title, allow_unicode=True)[:80] or "card"
                filename = f"{index:03}-{name}.webp"
                bundle.writestr(filename, bytes(card.picture.full))
                manifest.append(
                    {
                        "file": filename,
                        "title": card.title,
                        "type": card.kind,
                        "description": card.description,
                        "link": card.link,
                    }
                )
            check(len(manifest) == len(ids))
            bundle.writestr(
                "cards.json", json.dumps(manifest, ensure_ascii=False, indent=2)
            )
        archive.seek(0)
    except Exception:
        archive.close()
        raise
    return archive


def webp(image, size):
    """Make a bounded, static image without any supplied metadata."""
    image.thumbnail((size, size), Image.Resampling.LANCZOS)
    output = BytesIO()
    image.info.clear()
    image.save(output, "WEBP", quality=89)
    return output.getvalue()


def store_picture(upload):
    """Validate before decompressing, then deduplicate the encoded pixels."""
    if not upload or upload.size > MAX_BYTES:
        message = "Выберите изображение до 10 МБ."
        raise ValidationError(message)
    # A card exported by Yamtrack is already normalized. Reusing the exact
    # bytes avoids recompression and makes re-import idempotent.
    digest = hashlib.sha256(upload.read()).hexdigest()
    upload.seek(0)
    known = Picture.objects.only("pk").filter(digest=digest).first()
    if known:
        return known
    try:
        with Image.open(upload, formats=["PNG", "JPEG", "WEBP"]) as image:
            if image.width * image.height > MAX_PIXELS:
                message = "Изображение больше 24 мегапикселей."
                raise ValidationError(message)
            frame = ImageOps.exif_transpose(image).convert("RGBA")
            full = webp(frame, 1600)
            thumb = webp(frame, 240)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        message = "Изображение не распознано (PNG, JPEG, WebP)."
        raise ValidationError(message) from exc
    return Picture.objects.get_or_create(
        digest=hashlib.sha256(full).hexdigest(),
        defaults={"full": full, "thumb": thumb},
    )[0]


def owned_assets(user):
    """Avoid reading image blobs for the editor."""
    return TierAsset.objects.filter(owner=user).annotate(uses=Count("tierlist"))


@transaction.atomic
def edit_asset(user, fields, upload, pk=None):
    """Create or edit a reusable private asset."""
    asset = (
        TierAsset.objects.select_for_update().get(owner=user, pk=pk)
        if pk
        else TierAsset(owner=user)
    )
    if upload or not pk:
        if pk:
            release_pictures([asset.picture_id])
        asset.picture = store_picture(upload)
    asset.title = text(fields.get("title", ""), 160)
    asset.description = text(fields.get("description", ""), 1200)
    asset.link = text(fields.get("link", ""), 1000)
    asset.kind = fields.get("type", "")
    check(asset.kind in ["", *KINDS])
    if asset.link:
        URLValidator(schemes=["http", "https"])(asset.link)
    if not pk and fields.get("imported") == "1":
        existing = (
            owned_assets(user)
            .filter(
                picture=asset.picture,
                title=asset.title,
                kind=asset.kind,
                description=asset.description,
                link=asset.link,
            )
            .first()
        )
        if existing:
            return existing
    if not pk:
        reserve(user, TierAsset)
    asset.save()
    if upload:
        check_storage(user)
    return owned_assets(user).get(pk=asset.pk)
