"""Optional registration links using the normal allauth signup flow."""

import hashlib
import secrets
from datetime import timedelta

from allauth.account.views import SignupView
from django.conf import settings
from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.http import HttpResponseBadRequest
from django.shortcuts import redirect, render
from django.utils import timezone
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_http_methods

from .models import Invitation

MAX_ID_DIGITS = 18


def digest(token):
    """Fingerprint a high entropy token."""
    return hashlib.sha256(token.encode()).hexdigest()


@never_cache
@require_http_methods(["GET", "POST"])
def manage(request):
    """Issue a link once and list recent activations for this administrator."""
    if not request.user.is_superuser or not settings.REGISTRATION:
        raise PermissionDenied
    now = timezone.now()
    links = Invitation.objects.filter(issuer=request.user)
    token = ""
    if request.method == "POST":
        if request.POST.get("action") == "create":
            token = secrets.token_urlsafe(32)
            Invitation.objects.create(
                issuer=request.user,
                digest=digest(token),
                expires=now + timedelta(hours=72),
            )
        else:
            target = request.POST.get("revoke", "")
            if not target.isdecimal() or len(target) > MAX_ID_DIGITS:
                return HttpResponseBadRequest()
            links.filter(pk=target, used=None, revoked=None, expires__gt=now).update(
                revoked=now
            )
            return redirect("invitations")
    return render(
        request,
        "users/invitations.html",
        {
            "token": token,
            "now": now,
            "links": links.select_related("recipient").order_by("-pk")[:100],
        },
    )


class InvitedSignup(SignupView):
    """Respect allauth's signup policy, form validation and rate limits."""

    def get_context_data(self, **kwargs):
        """Keep the secret across form errors, outside request URLs."""
        return {
            **super().get_context_data(**kwargs),
            "invited": True,
            "invitation": self.request.POST.get("invitation", "")[:64],
        }

    @transaction.atomic
    def form_valid(self, form):
        """Atomically claim the invitation with account creation."""
        token = self.request.POST.get("invitation", "")
        now = timezone.now()
        valid = Invitation.objects.filter(
            digest=digest(token), used=None, revoked=None, expires__gt=now
        )
        if not valid.update(used=now):
            form.add_error(
                None, "Приглашение недействительно, отозвано или уже использовано."
            )
            return self.form_invalid(form)
        response = super().form_valid(form)
        if self.user and self.user.pk:
            Invitation.objects.filter(digest=digest(token)).update(recipient=self.user)
        else:
            transaction.set_rollback(True)
        return response
