"""Private image ingestion. Originals and EXIF metadata are not retained."""

import hashlib
from io import BytesIO

from django.core.exceptions import ValidationError
from django.core.validators import URLValidator
from django.db import transaction
from django.db.models import Count
from PIL import Image, ImageOps

from .boards import KINDS, check, text
from .models import Picture, TierAsset, release_pictures

MAX_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 24_000_000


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
    asset.save()
    return owned_assets(user).get(pk=asset.pk)
