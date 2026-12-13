"""Resource budgets shared by the tier editor and read-only links."""

from functools import wraps
from ipaddress import ip_address
from time import time
from uuid import UUID

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.db.models import Q, Sum
from django.db.models.functions import Length
from django.http import JsonResponse
from django.utils.crypto import salted_hmac

from .models import GuestLink, Picture, Snapshot, TierAsset, TierList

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
    "quick": 180,
    "profile": 90,
    "people": 90,
    "compare": 90,
    "track": 30,
    "export": 10,
    "copy": 15,
    "share": 20,
    "create": 30,
    "fork": 30,
    "picture": 5000,
    "poster": 1000,
    "shared_picture": 12000,
    "shared": 300,
    "guest": 300,
    "transfer": 10,
    "guest_search": 30,
    "fast_search": 180,
    "guest_access": 300,
    "manage_guests": 60,
}


def guest_address(request):
    """Use the immediate peer or the last hop supplied by the local reverse proxy."""
    peer = request.META.get("REMOTE_ADDR", "")
    try:
        if ip_address(peer).is_loopback:
            peer = request.headers.get("X-Real-IP", peer)
            chain = request.headers.get("X-Forwarded-For", "").rsplit(",", 2)
            if (
                len(chain) > 1
                and ip_address(peer).is_private
                and chain[-1].strip() == peer
            ):
                return str(ip_address(chain[-2].strip()))
    except ValueError:
        return "unknown"
    return peer


def over_budget(key, maximum):
    """Keep the original bucket expiry across increments."""
    return not cache.add(key, 1, MINUTE + 1) and cache.incr(key) > maximum


def fast_link(request):
    """Check the capability on each use, including after an admin loses access."""
    try:
        token = UUID(request.headers.get("X-Guest-Key", ""))
    except ValueError:
        return None
    return (
        GuestLink.objects.filter(
            token=token, issuer__is_active=True, issuer__is_superuser=True
        )
        .values_list("pk", flat=True)
        .first()
    )


def limited(view):
    """Use per-account limits, plus a shared ceiling for unauthenticated views."""

    @wraps(view)
    def wrapped(request, **kwargs):
        name = view.__name__
        key = request.user.pk or "public"
        if name.endswith("picture") and request.GET.get("full"):
            name = "full"
        if name == "guest_search" and "X-Guest-Key" in request.headers:
            key = fast_link(request)
            if not key:
                return JsonResponse(
                    {"error": "Ссылка для друзей недействительна."}, status=410
                )
            name = "fast_search"
        maximum = BUDGETS.get(name, 240)
        if name == "full":
            maximum = 2000 if request.user.pk else 500
        now = int(time())
        public_search = name == "guest_search"
        if public_search:
            key = salted_hmac("tiers.search", guest_address(request)).hexdigest()
        bucket = f"tiers:{name}:{key}:{now // MINUTE}"
        global_limit = {"guest_search": 180, "fast_search": 360}.get(name)
        if over_budget(bucket, maximum) or (
            global_limit
            and over_budget(f"tiers:catalog:{name}:{now // MINUTE}", global_limit)
        ):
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
    if (
        model is GuestLink
        and GuestLink.objects.filter(issuer=user).count() >= MAX_LINKS
    ):
        message = f"Отзовите одну из {MAX_LINKS} ссылок для друзей."
        raise ValidationError(message)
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
