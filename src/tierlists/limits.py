"""Resource budgets shared by the tier editor and read-only links."""

from functools import wraps
from time import time

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.db.models import Q, Sum
from django.db.models.functions import Length
from django.http import JsonResponse

from .models import Picture, Snapshot, TierAsset, TierList

MAX_ASSETS = 2000
MAX_BOARDS = 200
MAX_LINKS = 100
MAX_SHARED = 2000
MAX_IMPORT = 500
MAX_STORAGE = 512 * 1024 * 1024
MINUTE = 60
# Requests share the Redis counters across Gunicorn workers. Covers are
# loaded in bursts, so thumbnails have a much higher budget than writes.
BUDGETS = {
    "upload": 120,
    "pick": 90,
    "search": 90,
    "track": 30,
    "export": 10,
    "copy": 15,
    "share": 20,
    "create": 30,
    "fork": 30,
    "picture": 5000,
    "shared_picture": 12000,
    "shared": 300,
    "guest": 300,
}


def limited(view):
    """Use per-account limits, plus a shared ceiling for unauthenticated views."""

    @wraps(view)
    def wrapped(request, **kwargs):
        name = view.__name__
        key = request.user.pk or "public"
        if name.endswith("picture") and request.GET.get("full"):
            name = "full"
        maximum = BUDGETS.get(name, 240)
        if name == "full":
            maximum = 2000 if request.user.pk else 500
        now = int(time())
        bucket = f"tiers:{name}:{key}:{now // MINUTE}"
        if not cache.add(bucket, 1, MINUTE + 1) and cache.incr(bucket) > maximum:
            response = JsonResponse(
                {"error": "Слишком много запросов. Повторите через минуту."},
                status=429,
            )
            response["Retry-After"] = str(MINUTE - now % MINUTE)
            return response
        return view(request, **kwargs)

    return wrapped


def check_storage(user):
    """Include images retained by published versions, counting shared bytes once."""
    ids = Picture.objects.filter(
        Q(tierasset__owner=user) | Q(snapshot__board__owner=user)
    ).values("pk")
    total = Picture.objects.filter(pk__in=ids).aggregate(
        size=Sum(Length("full") + Length("thumb"))
    )["size"]
    if (total or 0) > MAX_STORAGE:
        message = "Лимит — 512 МБ. Удалите лишние карточки или отзовите старые ссылки."
        raise ValidationError(message)


def reserve(user, model):
    """Serialize checks with inserts in the caller's transaction."""
    get_user_model().objects.select_for_update().only("pk").get(pk=user.pk)
    if model is TierList and TierList.objects.filter(owner=user).count() >= MAX_BOARDS:
        message = f"Достигнут лимит в {MAX_BOARDS} досок."
        raise ValidationError(message)
    if (
        model is Snapshot
        and Snapshot.objects.filter(board__owner=user).count() >= MAX_LINKS
    ):
        message = f"Отзовите одну из {MAX_LINKS} действующих ссылок."
        raise ValidationError(message)
    if (
        model is TierAsset
        and TierAsset.objects.filter(owner=user).count() >= MAX_ASSETS
    ):
        message = f"Коллекция уже содержит {MAX_ASSETS} карточек."
        raise ValidationError(message)
