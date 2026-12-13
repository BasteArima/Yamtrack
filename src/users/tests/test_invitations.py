"""Exercise optional invitations through the real allauth forms."""

from django.test import Client, TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from users.models import Invitation, User


@override_settings(REGISTRATION=True, ACCOUNT_RATE_LIMITS=False)
class InvitationTests(TestCase):
    """Only administrators issue invitations. A valid signup consumes one."""

    def setUp(self):
        """Create an admin and a regular account."""
        self.admin = User.objects.create_user(username="issuer", is_superuser=True)
        self.client.force_login(self.admin)
        self.url = reverse("invitations")
        self.signup = reverse("invited_signup")
        self.fields = {
            "username": "newcomer",
            "password1": "Th3-original-salt!",
            "password2": "Th3-original-salt!",
        }

    def issue(self):
        """Retrieve the only copy of the raw token."""
        response = self.client.post(self.url, {"action": "create"})
        token = response.context["token"]
        self.assertContains(response, token)
        self.assertNotContains(self.client.get(self.url), token)
        return token

    def test_register(self):
        """A password typo retains the invite. Reuse fails, normal signup works."""
        token = self.issue()
        body = {**self.fields, "invitation": token}
        response = Client().post(self.signup, {**body, "password2": "bad"})
        self.assertContains(response, token)
        self.assertIsNone(Invitation.objects.get().used)
        self.assertEqual(Client().post(self.signup, body).status_code, 302)
        link = Invitation.objects.get()
        self.assertEqual(link.recipient.username, body["username"])
        self.assertIsNotNone(link.used)
        self.assertContains(
            Client().post(self.signup, {**body, "username": "another"}),
            "Приглашение недействительно",
        )
        self.assertFalse(User.objects.filter(username="another").exists())
        self.assertEqual(
            Client()
            .post(reverse("account_signup"), {**self.fields, "username": "another"})
            .status_code,
            302,
        )

    def test_access(self):
        """Invalid, expired and revoked links do not create accounts."""
        token = self.issue()
        self.client.post(self.url, {"revoke": Invitation.objects.get().pk})
        expired = self.issue()
        Invitation.objects.filter(revoked=None).update(expires=timezone.now())
        for value in (token, expired, "invalid"):
            self.assertContains(
                Client().post(self.signup, {**self.fields, "invitation": value}),
                "Приглашение недействительно",
            )
        self.client.force_login(User.objects.create_user(username="regular"))
        self.assertEqual(
            self.client.post(self.url, {"action": "create"}).status_code, 403
        )
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.assertEqual(Invitation.objects.count(), 2)
        self.assertFalse(User.objects.filter(username="newcomer").exists())
