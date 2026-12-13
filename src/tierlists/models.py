import uuid

from django.conf import settings
from django.db import models, transaction
from django.db.models.signals import post_delete, pre_delete
from django.dispatch import receiver


class GuestLink(models.Model):
    """Revocable capability for faster catalogue search only."""

    issuer = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    token = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    label = models.CharField(max_length=60, blank=True)
    created = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        """Do not include the bearer token in logs."""
        return self.label or f"Guest link #{self.pk}"


class Picture(models.Model):
    """Private, immutable WebPs backed up with PostgreSQL, never public MEDIA_URL."""

    digest = models.CharField(max_length=64, unique=True)
    full = models.BinaryField()
    thumb = models.BinaryField()

    def __str__(self):
        """Short content fingerprint."""
        return self.digest[:12]


class TierAsset(models.Model):
    """A reusable personal upload with no effect on tracked media."""

    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    picture = models.ForeignKey(Picture, on_delete=models.PROTECT)
    title = models.CharField(max_length=160, blank=True)
    description = models.CharField(max_length=1200, blank=True)
    link = models.URLField(max_length=1000, blank=True)
    kind = models.CharField(max_length=16, blank=True)

    def __str__(self):
        """Fall back to the id for unnamed uploads."""
        return self.title or f"#{self.pk}"


class TierList(models.Model):
    """Keep the ordered rows as a single versioned document for atomic edits."""

    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    title = models.CharField(max_length=100)
    kind = models.CharField(max_length=16)
    layout = models.JSONField()
    revision = models.PositiveIntegerField(default=1)
    updated = models.DateTimeField(auto_now=True)
    # Materialized references allow bulk lookups, permission checks and safe deletion.
    items = models.ManyToManyField("app.Item", blank=True)
    assets = models.ManyToManyField(TierAsset, blank=True)

    def __str__(self):
        """Board title."""
        return self.title


class Snapshot(models.Model):
    """An explicitly shared, revocable copy. Never expose the live draft."""

    token = models.UUIDField(default=uuid.uuid4, unique=True, editable=False)
    board = models.ForeignKey(TierList, on_delete=models.CASCADE)
    payload = models.JSONField()
    can_copy = models.BooleanField(default=False)
    on_profile = models.BooleanField(default=False)
    pictures = models.ManyToManyField(Picture, blank=True)
    created = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        """Use a stable label without the access token."""
        return f"Snapshot #{self.pk}"


def release_pictures(ids):
    """Reclaim only pictures no longer held by a personal card or a snapshot."""

    def release():
        Picture.objects.filter(
            pk__in=ids, tierasset__isnull=True, snapshot__isnull=True
        ).delete()

    transaction.on_commit(release, robust=True)


@receiver(post_delete, sender=TierAsset)
def release_upload(instance, **_kwargs):
    """Defer collection until cascades finish."""
    release_pictures([instance.picture_id])


@receiver(pre_delete, sender=Snapshot)
def release_snapshot(instance, **_kwargs):
    """Read the picture ids before Django removes the join rows."""
    release_pictures(list(instance.pictures.values_list("pk", flat=True)))
