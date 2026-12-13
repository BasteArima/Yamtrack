"""Integration checks for board integrity, access and portability."""

import json
from io import BytesIO
from unittest.mock import patch
from zipfile import ZipFile

from django.contrib.auth import get_user_model
from django.core import signing
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client, TestCase
from django.urls import reverse
from PIL import Image

from app.models import Game, Item, Movie, Status
from lists.models import CustomList

from . import boards
from .models import Picture, Snapshot, TierAsset, TierList
from .views import GUEST_SALT


def upload_file(color="red"):
    """Build a real image with a file name that must never leak."""
    output = BytesIO()
    Image.new("RGB", (300, 140), color).save(output, "PNG")
    return SimpleUploadedFile("private_file.png", output.getvalue())


class TierListTests(TestCase):
    """Two users and a guest interacting with independent drafts."""

    def setUp(self):
        """Start with two games including a valid zero rating."""
        self.owner = get_user_model().objects.create_user(username="tierowner")
        self.friend = get_user_model().objects.create_user(username="tierfriend")
        self.client.force_login(self.owner)
        self.other = Client()
        self.other.force_login(self.friend)
        self.guest = Client()
        self.item = Item.objects.create(
            media_id="11", source="igdb", media_type="game", title="Test"
        )
        Game.objects.bulk_create(
            [Game(user=self.owner, item=self.item, score=0, status=Status.COMPLETED)]
        )
        self.key = f"i{self.item.pk}"
        self.doc = {
            "rows": [
                {"name": "S", "color": "#fb8888", "ids": []},
                {"name": "D", "color": "#88bbfb", "ids": []},
            ],
            "statuses": ["Completed"],
            "live": True,
            "fit": "cover",
            "ratio": "portrait",
        }
        self.fields = {
            "name": "Test",
            "type": "game",
            "layout": self.doc,
            "revision": 1,
        }
        self.board = boards.create(self.owner, self.fields)
        self.url = reverse("tierlists:edit", args=[self.board.pk])
        self.save_url = self.url + "save/"

    def post(self, path, body, *, other=False):
        """Send a JSON command."""
        client = self.other if other else self.client
        return client.post(path, body, content_type="application/json")

    def upload(self):
        """Blank title and no status are intentional."""
        result = self.client.post("/tiers/assets/", {"image": upload_file()})
        self.assertEqual(result.status_code, 200)
        return result.json()

    def test_people_privacy(self):
        """Only show consenting members and viewer-visible titles in feed and stats."""
        profile = reverse("social_profile", args=[self.owner.pk])
        people = reverse("people")
        self.assertEqual(self.guest.get(profile).status_code, 404)
        self.assertEqual(self.other.get(profile).status_code, 404)
        self.assertNotContains(self.other.get(people), self.owner.username)
        self.assertEqual(self.client.get(profile).context["mean"], 0)
        self.assertRedirects(
            self.client.post(people, {"audience": "members", "bio": "bio-test"}),
            profile,
        )
        Game.objects.bulk_create(
            [Game(user=self.friend, item=self.item, score=7, status=Status.COMPLETED)]
        )
        self.assertEqual(self.guest.get(profile).status_code, 404)
        self.assertContains(self.other.get(people), "bio-test")
        self.assertEqual(self.other.get(profile).context["distance"], 7)
        self.client.post(people, {"audience": "public"})
        self.assertEqual(self.guest.get(profile).context["total"], 1)
        type(self.owner).objects.filter(pk=self.owner.pk).update(
            game_visibility="owner_only"
        )
        self.assertEqual(self.other.get(profile).context["total"], 0)
        self.assertFalse(self.other.get(people).context["events"])
        type(self.owner).objects.filter(pk=self.owner.pk).update(is_public=False)
        self.assertEqual(self.other.get(profile).status_code, 404)

    def test_publication_and_comparison(self):
        """Recheck publication access on images, comparisons and imports."""
        card = self.upload()
        self.doc["rows"][0]["ids"] = [self.key, card["key"]]
        self.post(self.save_url, self.fields)
        share = self.url + "share/"
        options = {"revision": 2, "profile": True, "copy": True}
        self.assertEqual(self.post(share, options).status_code, 400)
        self.client.post(reverse("people"), {"audience": "members"})
        plain = self.post(share, {"revision": 2}).json()["url"]
        first = self.post(share, options).json()["url"]
        link = self.post(share, options).json()["url"]
        self.assertEqual(self.client.get(first).status_code, 404)
        self.assertEqual(self.guest.get(link).status_code, 404)
        payload = self.other.get(link).context["initial"]["shared"]
        picture = payload["cards"][card["key"]]["image"]
        self.assertEqual(self.guest.get(picture).status_code, 404)
        self.assertEqual(self.other.get(picture).status_code, 200)
        self.assertContains(
            self.other.get(reverse("social_profile", args=[self.owner.pk])), link
        )
        copy = {"positions": True, "keys": [self.key, card["key"]]}
        new = self.post(link + "copy/", copy, other=True).json()["id"]
        compare = link + f"compare/{new}/"
        self.assertEqual(self.client.get(compare).status_code, 404)
        result = self.other.get(compare).json()
        self.assertEqual(result["percent"], 100)
        self.assertEqual(len(result["common"]), 2)
        target = TierList.objects.get(pk=new)
        rows = target.layout["rows"]
        rows[1]["ids"].append(rows[0]["ids"].pop())
        target.save()
        self.assertEqual(self.other.get(compare).json()["percent"], 50)
        self.client.post(reverse("people"), {"audience": "private"})
        for path in (compare, picture, link):
            self.assertEqual(self.other.get(path).status_code, 404)
        self.assertEqual(self.post(link + "copy/", copy, other=True).status_code, 404)
        self.assertEqual(self.guest.get(plain).status_code, 200)

    @patch("tierlists.posters.requests.get")
    def test_safe_poster(self, fetch):
        """Only use signed TMDB filenames and ignore arbitrary client URLs."""
        url = reverse("tierlists:poster")

        def signed(image):
            return {"ticket": signing.dumps({"image": image}, salt=GUEST_SALT)}

        self.assertEqual(self.guest.get(url, {"ticket": "bad"}).status_code, 404)
        self.assertEqual(
            self.guest.get(url, signed("https://example.org/a.jpg")).status_code, 404
        )
        self.assertEqual(self.other.get(url, {"key": self.key}).status_code, 404)
        fetch.assert_not_called()
        response = fetch.return_value.__enter__.return_value
        response.status_code = 200
        response.iter_content.return_value = [upload_file().read()]
        params = signed("https://image.tmdb.org/t/p/original/Example6.jpg")
        self.assertEqual(self.guest.get(url, params)["Content-Type"], "image/png")
        self.assertEqual(self.guest.get(url, params).status_code, 200)
        fetch.assert_called_once_with(
            "https://image.tmdb.org/t/p/w500/Example6.jpg",
            timeout=(3, 5),
            allow_redirects=False,
            stream=True,
        )

    def test_quick_search(self):
        """Keep private results scoped and support one-character queries."""
        url = reverse("tierlists:quick")
        params = {"type": "game", "q": "T"}
        self.assertFalse(self.other.get(url, params).json()["cards"])
        self.assertEqual(
            self.client.get(url, params).json()["cards"][0]["key"], self.key
        )

    def test_guest_entry(self):
        """Guests and signed-in users can find the editor without creating a board."""
        self.assertContains(
            self.guest.get(reverse("account_login")), reverse("tierlists:guest")
        )
        self.assertFalse(
            self.other.get(reverse("tierlists:home")).context["initial"]["manageGuests"]
        )
        self.assertEqual(
            self.guest.post(
                reverse("tierlists:guest_links"), {"action": "create"}
            ).status_code,
            302,
        )
        self.assertEqual(
            self.post(
                reverse("tierlists:guest_links"), {"action": "create"}
            ).status_code,
            403,
        )

    @patch("tierlists.views.services.search")
    @patch.dict("tierlists.limits.BUDGETS", guest_search=1, fast_search=2)
    def test_guest_links(self, search):
        """Scope reusable links to search, separate quotas and enforce revocation."""
        self.owner.is_superuser = True
        self.owner.save(update_fields=["is_superuser"])
        endpoint = reverse("tierlists:guest_links")
        verify = reverse("tierlists:guest_access")
        url = reverse("tierlists:guest_search")
        self.assertTrue(
            self.client.get(reverse("tierlists:home")).context["initial"][
                "manageGuests"
            ]
        )
        link = self.post(endpoint, {"action": "create", "label": "Tester"}).json()[
            "links"
        ][0]
        self.assertEqual(
            self.post(endpoint, {"action": "list"}).json()["links"], [link]
        )
        self.assertEqual(link["name"], "Tester")
        self.assertEqual(
            self.post(endpoint, {"action": "list"}, other=True).status_code, 403
        )
        self.friend.is_superuser = True
        self.friend.save(update_fields=["is_superuser"])
        revoke = {"action": "revoke", "id": link["id"]}
        self.assertEqual(
            self.post(endpoint, {"action": "list"}, other=True).json()["links"], []
        )
        self.assertEqual(self.post(endpoint, revoke, other=True).status_code, 404)
        key = link["url"].split("#fast=")[1]
        guest = Client(REMOTE_ADDR="192.0.2.44")
        header = {"HTTP_X_GUEST_KEY": key}
        self.assertTrue(guest.get(verify, **header).json()["fast"])
        self.assertFalse(guest.get(verify, {"fast": key}).json()["fast"])
        self.assertEqual(
            guest.get(reverse("tierlists:home"), **header).status_code, 302
        )
        self.assertEqual(
            guest.post(reverse("tierlists:transfer"), {}, **header).status_code, 302
        )
        search.return_value = {"results": []}
        query = {"q": "M", "type": "movie"}
        self.assertEqual(guest.get(url, query).status_code, 200)
        self.assertEqual(guest.get(url, query).status_code, 429)
        self.assertEqual(guest.get(url, query, **header).status_code, 200)
        self.assertEqual(guest.get(url, query, **header).status_code, 200)
        self.assertEqual(guest.get(url, query, **header).status_code, 429)
        self.assertEqual(self.post(endpoint, revoke).json()["links"], [])
        self.assertFalse(guest.get(verify, **header).json()["fast"])
        self.assertEqual(guest.get(url, query, **header).status_code, 410)
        self.assertEqual(search.call_count, 3)

    def test_guest(self):
        """Guests receive an empty shell and cannot upload or create server data."""
        page = self.guest.get("/tiers/guest/")
        self.assertTrue(page.context["initial"]["guest"])
        self.assertNotIn("cards", page.context["initial"])
        self.assertNotIn("board", page.context["initial"])
        self.assertEqual(self.guest.post("/tiers/guest/").status_code, 405)
        self.assertEqual(
            self.guest.post("/tiers/assets/", {"image": upload_file()}).status_code, 302
        )
        self.assertFalse(TierAsset.objects.exists())

    @patch("tierlists.limits.MAX_STORAGE", 1)
    def test_storage_limit(self):
        """Rollback the image as well as the asset when a quota is exceeded."""
        self.assertEqual(
            self.client.post("/tiers/assets/", {"image": upload_file()}).status_code,
            400,
        )
        self.assertFalse(Picture.objects.exists())
        self.assertFalse(TierAsset.objects.exists())

    @patch("tierlists.limits.MAX_ASSETS", 1)
    def test_capacity(self):
        """Re-importing the same WebP does not use another slot."""
        original = self.upload()
        image = self.client.get(original["image"] + "?full=1").content
        data = {"image": SimpleUploadedFile("export.webp", image), "imported": "1"}
        self.assertEqual(
            self.client.post("/tiers/assets/", data).json()["key"], original["key"]
        )
        result = self.client.post("/tiers/assets/", {"image": upload_file("blue")})
        self.assertEqual(result.status_code, 400)
        self.assertEqual(Picture.objects.count(), 1)

    @patch.dict("tierlists.limits.BUDGETS", {"export": 0})
    def test_rate_limit(self):
        """An exceeded budget returns a retry hint."""
        with (
            patch("tierlists.limits.cache.add", return_value=False),
            patch("tierlists.limits.cache.incr", return_value=2),
        ):
            response = self.client.get("/tiers/assets/export/")
        self.assertEqual(response.status_code, 429)
        self.assertIn("Retry-After", response)

    @patch("app.models.Item.fetch_releases")
    def test_explicit_tracking(self, _fetch):
        """An explicit command adds one entry and does not overwrite prior scores."""
        another = Item.objects.create(
            media_id="400", source="igdb", media_type="game", title="Game"
        )
        endpoint = self.url + "track/"
        fields = {"key": f"i{another.pk}", "status": "Planning", "score": "8.5"}
        self.assertEqual(self.post(endpoint, fields).status_code, 404)
        self.board.items.add(another)
        self.assertEqual(self.post(endpoint, fields, other=True).status_code, 404)
        self.assertEqual(
            self.post(endpoint, {**fields, "score": "12"}).status_code, 400
        )
        self.assertEqual(self.post(endpoint, fields).status_code, 200)
        self.assertEqual(self.post(endpoint, {**fields, "score": "7"}).status_code, 400)
        self.assertEqual(Game.objects.get(item=another).score, 8.5)

    def test_owner_only(self):
        """Draft URLs and commands don't grant access by id."""
        for url in (self.url, self.url + "library/"):
            self.assertEqual(self.other.get(url).status_code, 404)
            self.assertEqual(self.guest.get(url).status_code, 302)
        self.assertEqual(
            self.post(self.save_url, self.fields, other=True).status_code, 404
        )
        self.assertEqual(
            self.post(self.url + "delete/", self.fields, other=True).status_code, 404
        )
        self.assertEqual(self.client.get(self.save_url).status_code, 405)
        self.assertContains(self.client.get("/tiers/"), "tier-data")
        self.assertEqual(self.other.get("/tiers/").context["initial"]["lists"], [])

    def test_integrity(self):
        """Keep zero, ranking and progress separate and reject stale edits."""
        self.doc["rows"][0]["ids"] = [self.key]
        self.assertEqual(self.post(self.save_url, self.fields).json()["revision"], 2)
        self.assertEqual(self.post(self.save_url, self.fields).status_code, 409)
        self.assertEqual(self.post(self.url + "delete/", self.fields).status_code, 409)
        response = self.client.get(self.url)
        initial = response.context["initial"]
        self.assertEqual(initial["board"]["layout"]["rows"], self.doc["rows"])
        self.assertEqual(initial["cards"][0]["score"], 0)
        self.assertIn("/details/igdb/game/", initial["cards"][0]["link"])
        game = Game.objects.get(user=self.owner)
        self.assertEqual((game.score, game.progress, game.status), (0, 0, "Completed"))

    def test_conflict_copy(self):
        """Recover local edits and never copy another user's board or links."""
        self.post(self.save_url, self.fields)
        self.doc["rows"][0]["ids"] = [self.key]
        self.assertEqual(self.post(self.save_url, self.fields).status_code, 409)
        url = self.url + "fork/"
        self.assertEqual(self.post(url, self.fields, other=True).status_code, 404)
        result = self.post(url, self.fields).json()
        copy = TierList.objects.get(pk=result["id"], owner=self.owner)
        self.board.refresh_from_db()
        self.assertEqual(copy.layout["rows"], self.doc["rows"])
        self.assertEqual(self.board.layout["rows"][0]["ids"], [])
        self.assertEqual(copy.items.get(), self.item)
        self.assertFalse(copy.snapshot_set.exists())

    def test_invalid_layout(self):
        """Reject foreign references, duplicates and injected styles."""
        a = TierAsset.objects.create(
            owner=self.friend,
            picture=Picture.objects.create(digest="abc", full=b"", thumb=b""),
        )
        for bad in ([self.key, self.key], ["i83845"], [f"a{a.pk}"], [1], "i1"):
            self.doc["rows"][0]["ids"] = bad
            self.assertEqual(self.post(self.save_url, self.fields).status_code, 400)
        self.doc["rows"][0].update(ids=[], color="red;display:none")
        self.assertEqual(self.post(self.save_url, self.fields).status_code, 400)
        self.board.refresh_from_db()
        self.assertEqual(self.board.revision, 1)

    def test_upload_and_edit(self):
        """An upload requires an image only and is outside global search."""
        initial_count = Item.objects.count()
        c = self.upload()
        self.assertEqual(c["title"], "")
        self.assertEqual(Item.objects.count(), initial_count)
        self.assertNotContains(self.client.get(self.url), "private_file.png")
        self.assertEqual(self.other.get(c["image"]).status_code, 404)
        self.assertEqual(self.guest.get(c["image"]).status_code, 302)
        result = self.client.get(c["image"])
        self.assertIn("no-store", result["Cache-Control"])
        self.assertEqual(Image.open(BytesIO(result.content)).size, (240, 112))
        self.assertEqual(
            self.client.post(
                "/tiers/assets/", {"image": SimpleUploadedFile("not.png", b"bad")}
            ).status_code,
            400,
        )
        path = c["image"].removesuffix("image/")
        self.assertEqual(
            self.client.post(path, {"link": "javascript:alert(1)"}).status_code, 400
        )
        self.assertEqual(self.other.post(path, {"title": "mine"}).status_code, 404)
        self.doc["added"] = [c["key"]]
        self.post(self.save_url, self.fields)
        self.assertEqual(self.client.get(path + "boards/").json()["titles"], ["Test"])
        self.assertEqual(self.other.get(path + "boards/").status_code, 404)
        self.assertEqual(self.post(path + "remove/", {}).status_code, 400)
        self.post(self.url + "delete/", {"revision": 2})
        self.assertEqual(self.client.get(c["image"]).status_code, 200)
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.post(path + "remove/", {}).status_code, 200)
        self.assertFalse(Picture.objects.exists())

    def test_private_export(self):
        """Only selected images leave the account, without sharing or tracking."""
        first = self.upload()
        second = self.client.post(
            "/tiers/assets/",
            {"image": upload_file("blue"), "title": "../Игра", "description": "Текст"},
        ).json()
        url = reverse("tierlists:export")
        query = {"card": [second["key"], first["key"]]}
        self.assertEqual(self.guest.get(url, query).status_code, 302)
        self.assertEqual(self.other.get(url, query).status_code, 400)
        for invalid in ([], [first["key"]] * 2, [self.key], ["a1/.."]):
            self.assertEqual(self.client.get(url, {"card": invalid}).status_code, 400)
        response = self.client.get(url, query)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(response["Content-Type"], "application/zip")
        with ZipFile(BytesIO(b"".join(response.streaming_content))) as archive:
            self.assertEqual(
                archive.namelist(), ["001-игра.webp", "002-card.webp", "cards.json"]
            )
            metadata = json.loads(archive.read("cards.json"))
            self.assertEqual(metadata[0]["description"], "Текст")
            self.assertEqual(metadata[1]["title"], "")
            self.assertEqual(
                archive.read("001-игра.webp"),
                self.client.get(second["image"] + "?full=1").content,
            )
        self.assertFalse(Snapshot.objects.exists())

    def test_share_and_revoke(self):
        """Only selected snapshot data and pictures are visible after publishing."""
        c = self.upload()
        self.doc["rows"][1]["ids"] = [c["key"], self.key]
        self.post(self.save_url, self.fields)
        link = self.post(self.url + "share/", {"revision": 2}).json()["url"]
        shared = self.guest.get(link)
        self.assertEqual(shared.status_code, 200)
        public = shared.context["initial"]["shared"]
        image = public["cards"][c["key"]]["image"]
        self.assertNotIn("score", public["cards"][self.key])
        self.assertNotIn("status", public["cards"][self.key])
        self.assertNotIn("added", public)
        self.assertEqual(
            self.post(link + "copy/", {"keys": [self.key]}, other=True).status_code, 404
        )
        original = self.guest.get(image).content
        path = c["image"].removesuffix("image/")
        self.client.post(path, {"image": upload_file("green"), "title": "changed"})
        self.assertEqual(self.guest.get(image).content, original)
        self.assertNotEqual(self.client.get(c["image"]).content, original)
        self.assertEqual(self.post(link + "revoke/", {}, other=True).status_code, 404)
        with self.captureOnCommitCallbacks(execute=True):
            self.post(link + "revoke/", {})
        self.assertEqual(self.guest.get(link).status_code, 404)
        self.assertEqual(self.guest.get(image).status_code, 404)
        self.assertEqual(Picture.objects.count(), 1)

    def test_bundle(self):
        """Seven of fifty, a repeat and then all cards are independent copies."""
        self.upload()
        pic = Picture.objects.get()
        TierAsset.objects.bulk_create(
            [
                TierAsset(owner=self.owner, picture=pic, title=f"Card {i}")
                for i in range(49)
            ]
        )
        ids = [f"a{k}" for k in TierAsset.objects.values_list("pk", flat=True)]
        link = self.post(
            self.url + "share/",
            {"revision": 1, "bundle": True, "keys": ids, "name": "Set", "copy": True},
        ).json()["url"]
        endpoint = link + "copy/"
        for selection, count in [(ids[:7], 7), (ids[:7], 7), (ids, 50)]:
            response = self.post(
                endpoint, {"keys": selection, "target": "assets"}, other=True
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(self.friend.tierasset_set.count(), count)
        self.assertEqual(
            self.post(endpoint, {"keys": ["a99999"]}, other=True).status_code, 400
        )
        new = self.post(endpoint, {"keys": ids[:7]}, other=True).json()
        target = TierList.objects.get(pk=new["id"], owner=self.friend)
        self.assertEqual(len(target.layout["added"]), 7)
        self.post(endpoint, {"keys": ids, "target": target.pk}, other=True)
        target.refresh_from_db()
        self.assertEqual(len(target.layout["added"]), 50)
        self.assertEqual(
            self.post(
                endpoint, {"keys": ids, "target": self.board.pk}, other=True
            ).status_code,
            404,
        )
        self.post(link + "revoke/", {})
        self.assertFalse(Snapshot.objects.exists())
        self.owner.tierasset_set.all().delete()
        self.assertEqual(self.friend.tierasset_set.count(), 50)
        self.assertEqual(Picture.objects.count(), 1)

    def test_library_refresh(self):
        """A new game can appear in the tray without mutating ranks or scores."""
        self.doc["rows"][0]["ids"] = [self.key]
        self.post(self.save_url, self.fields)
        url = self.url + "library/"
        self.assertEqual(len(self.client.get(url).json()["cards"]), 1)
        item = Item.objects.create(
            media_id="33", source="igdb", media_type="game", title="Another"
        )
        Game.objects.bulk_create(
            [Game(user=self.owner, item=item, score=10, status=Status.COMPLETED)]
        )
        fresh = self.client.get(url).json()
        self.assertEqual(fresh["revision"], 2)
        self.assertEqual(sorted(float(c["score"]) for c in fresh["cards"]), [0, 10])
        self.board.refresh_from_db()
        self.assertEqual(self.board.layout["rows"], self.doc["rows"])
        self.assertEqual(self.board.items.count(), 1)

    def test_only_uploads(self):
        """An empty account can reuse an untitled card without tracking media."""
        c = self.other.post("/tiers/assets/", {"image": upload_file()}).json()
        fields = {**self.fields, "type": "custom", "source": "empty"}
        first = boards.create(self.friend, fields)
        second = boards.create(self.friend, fields)
        for board in (first, second):
            self.doc["rows"][0]["ids"] = [c["key"]]
            boards.update(self.friend, board.pk, fields)
            self.assertEqual(board.assets.count(), 1)
        path = c["image"].removesuffix("image/")
        self.assertEqual(len(self.other.get(path + "boards/").json()["titles"]), 2)
        self.assertFalse(Game.objects.filter(user=self.friend).exists())
        self.assertEqual(Item.objects.count(), 1)

    def test_matching_assets(self):
        """Matching images and labels collapse to the first ranked copy."""
        first, second = self.upload(), self.upload()
        self.doc["rows"][0]["ids"] = [first["key"]]
        self.doc["rows"][1]["ids"] = [second["key"]]
        self.post(self.save_url, self.fields)
        link = self.post(self.url + "share/", {"revision": 2, "copy": True}).json()
        body = {"keys": [second["key"], first["key"]], "positions": True}
        result = self.post(link["url"] + "copy/", body, other=True)
        board = TierList.objects.get(owner=self.friend, pk=result.json()["id"])
        self.assertEqual(board.assets.count(), 1)
        self.assertEqual([len(r["ids"]) for r in board.layout["rows"]], [1, 0])

    def test_fixed_source(self):
        """User lists require access; frozen selection honours the original filter."""
        custom = CustomList.objects.create(name="Private", owner=self.owner)
        custom.items.add(self.item)
        params = {**self.fields, "source": custom.pk}
        self.assertEqual(self.post("/tiers/new/", params, other=True).status_code, 400)
        board = boards.create(self.owner, params)
        self.assertFalse(board.layout["live"])
        self.assertEqual(board.layout["added"], [self.key])
        self.doc.update(live=False, query="missing")
        self.assertEqual(boards.create(self.owner, self.fields).layout["added"], [])
        for kind in boards.TYPES:
            data = {**self.fields, "type": kind}
            board = boards.create(self.owner, data)
            self.assertIsInstance(boards.library(self.owner, board), list)

    @patch("tierlists.views.services.search")
    def test_guest_catalogue(self, search):
        """Guests can use short titles without reading or writing personal data."""
        search.return_value = {"results": [{"media_id": 11, "title": "Test"}]}
        url = reverse("tierlists:guest_search")
        for q in ["M", "Up", "P.T."]:
            card = self.guest.get(url, {"q": q, "type": "game"}).json()["cards"][0]
            self.assertFalse({"key", "link", "score", "status"}.intersection(card))
            search.assert_called_with("game", q, 1, "igdb", show_adult_titles=False)
        for q in ["", "x" * 121, 'a"b']:
            self.guest.get(url, {"q": q, "type": "game"})
        self.guest.get(url, {"q": "M", "type": "season"})
        self.assertEqual(search.call_count, 3)
        self.assertEqual(Item.objects.count(), 1)

    @patch("tierlists.views.services.search")
    def test_transfer(self, search):
        """Only signed catalogue results and own uploads can be transferred."""
        search.return_value = {"results": [{"media_id": 98, "title": "Other game"}]}
        hit = self.guest.get(
            reverse("tierlists:guest_search"), {"q": "Other", "type": "game"}
        ).json()["cards"][0]
        url = reverse("tierlists:transfer")
        asset = self.upload()
        self.doc["rows"][0]["ids"] = ["i1"]
        self.doc["added"] = ["a2"]
        refs = {"i1": hit["ticket"] + "x", "a2": asset["key"]}
        body = {**self.fields, "refs": refs}
        self.assertEqual(
            self.guest.post(url, body, content_type="application/json").status_code, 302
        )
        self.assertEqual(self.post(url, body).status_code, 400)
        refs["i1"] = hit["ticket"]
        self.assertEqual(self.post(url, body, other=True).status_code, 404)
        self.assertEqual(Item.objects.count(), 1)
        result = self.post(url, body).json()
        saved = TierList.objects.get(owner=self.owner, pk=result["id"])
        self.assertEqual(saved.kind, "mixed")
        self.assertFalse(saved.layout["live"])
        self.assertEqual(saved.layout["added"], [asset["key"]])
        self.assertEqual(saved.layout["rows"][0]["ids"], [f"i{saved.items.get().pk}"])
        self.assertEqual(Game.objects.count(), 1)
        self.assertEqual(self.other.get(result["url"]).status_code, 404)

    @patch("tierlists.views.services.search")
    @patch.dict("tierlists.limits.BUDGETS", guest_search=1)
    def test_guest_rate(self, search):
        """Ignore arbitrary leftmost forwarded values and separate proxy clients."""
        search.return_value = {"results": []}
        url = reverse("tierlists:guest_search")

        def find(prefix, client):
            return self.guest.get(
                url,
                {"q": "M", "type": "movie"},
                HTTP_X_REAL_IP="172.16.0.1",
                HTTP_X_FORWARDED_FOR=f"{prefix}, {client}, 172.16.0.1",
            )

        self.assertEqual(find("1.2.3.4", "192.0.2.10").status_code, 200)
        self.assertEqual(find("5.6.7.8", "192.0.2.10").status_code, 429)
        self.assertEqual(find("1.2.3.4", "192.0.2.11").status_code, 200)

    def test_other_library_category(self):
        """Only explicit picks join the board and keep their original scores."""
        film = Item.objects.create(
            media_id="21", media_type="movie", source="tmdb", title="Film"
        )
        other = Item.objects.create(
            media_id="22", media_type="movie", source="tmdb", title="Other"
        )
        Movie.objects.bulk_create(
            [
                Movie(user=self.owner, item=film, status=Status.COMPLETED, score=8.5),
                Movie(user=self.friend, item=other, status=Status.COMPLETED, score=7),
            ]
        )
        url = self.url + "library/"
        self.assertEqual(self.other.get(url, {"type": "movie"}).status_code, 404)
        self.assertEqual(self.client.get(url, {"type": "bogus"}).status_code, 404)
        films = self.client.get(url, {"type": "movie"}).json()["cards"]
        self.assertEqual([x["title"] for x in films], ["Film"])
        self.assertEqual(len(self.client.get(url).json()["cards"]), 1)
        self.doc["added"] = [f"i{other.pk}"]
        self.assertEqual(self.post(self.save_url, self.fields).status_code, 400)
        self.doc["added"] = [films[0]["key"]]
        self.assertEqual(self.post(self.save_url, self.fields).status_code, 200)
        self.board.refresh_from_db()
        self.assertEqual(self.board.kind, "game")
        self.assertTrue(self.board.layout["live"])
        self.assertEqual(self.board.layout["statuses"], ["Completed"])
        cards = self.client.get(url).json()["cards"]
        self.assertEqual(len(cards), 2)
        self.assertEqual(
            float(next(c for c in cards if c["type"] == "movie")["score"]), 8.5
        )

    @patch("tierlists.views.services.search")
    def test_cross_category_hit(self, search):
        """A signed movie can be ranked on a game board without starting tracking."""
        search.return_value = {
            "results": [{"media_id": 98, "title": "Film", "image": ""}]
        }
        hit = self.client.get("/tiers/search/", {"q": "Film", "type": "movie"}).json()[
            "cards"
        ][0]
        ticket = {"ticket": hit["ticket"]}
        self.assertEqual(
            self.post(self.url + "pick/", ticket, other=True).status_code, 404
        )
        other_board = boards.create(self.friend, self.fields)
        self.assertEqual(
            self.post(
                reverse("tierlists:pick", args=[other_board.pk]), ticket, other=True
            ).status_code,
            400,
        )
        added = self.post(self.url + "pick/", ticket).json()
        self.doc["rows"][0]["ids"] = [added["key"]]
        self.assertEqual(self.post(self.save_url, self.fields).status_code, 200)
        self.assertEqual(
            self.client.get(self.url).context["initial"]["board"]["type"], "game"
        )
        self.assertEqual(self.board.items.get().media_type, "movie")
        self.assertFalse(Movie.objects.exists())

    @patch("tierlists.views.services.search")
    def test_provider(self, search):
        """Only signed catalogue results become untracked items."""
        search.return_value = {
            "results": [{"media_id": 98, "title": "Other game", "image": ""}]
        }
        result = self.client.get(
            "/tiers/search/", {"q": "other", "type": "game"}
        ).json()["cards"][0]
        endpoint = self.url + "pick/"
        self.assertEqual(
            self.post(endpoint, {"ticket": result["ticket"] + "1"}).status_code, 400
        )
        added = self.post(endpoint, {"ticket": result["ticket"]}).json()
        self.doc["rows"][0]["ids"] = [added["key"]]
        self.assertEqual(self.post(self.save_url, self.fields).status_code, 200)
        self.assertEqual(Game.objects.count(), 1)
        self.assertEqual(Item.objects.count(), 2)
        self.assertEqual(self.client.get(self.url + "library/").status_code, 200)
