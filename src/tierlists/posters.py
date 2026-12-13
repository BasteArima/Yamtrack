"""Same-origin fallback for canvas exports when TMDB omits CORS headers."""

import re
from hashlib import sha256

import requests
from django.core.cache import cache
from django.http import Http404, HttpResponse

TMDB = re.compile(
    r"https://image\.tmdb\.org/t/p/(?:w\d{2,4}|original)/([a-zA-Z0-9_-]{1,100}\.(?:jpg|jpeg|png|webp))"
)
MAX_BYTES = 3 * 1024 * 1024


def poster_response(image):
    """Fetch only a canonical TMDB poster, with no redirects or arbitrary URL input."""
    match = TMDB.fullmatch(image)
    if not match:
        raise Http404
    filename = match[1]
    key = "tiers:poster:" + sha256(filename.encode()).hexdigest()
    content = cache.get(key)
    if content is None:
        try:
            with requests.get(
                f"https://image.tmdb.org/t/p/w500/{filename}",
                stream=True,
                timeout=(3, 5),
                allow_redirects=False,
            ) as response:
                if response.status_code != requests.codes.ok:
                    raise Http404
                buf = bytearray()
                for chunk in response.iter_content(65536):
                    buf.extend(chunk)
                    if len(buf) > MAX_BYTES:
                        raise Http404
        except requests.RequestException as exc:
            raise Http404 from exc
        binary = bytes(buf)
        if binary.startswith(b"\xff\xd8\xff"):
            mime = "image/jpeg"
        elif binary.startswith(b"\x89PNG\r\n\x1a\n"):
            mime = "image/png"
        elif binary.startswith(b"RIFF") and binary[8:12] == b"WEBP":
            mime = "image/webp"
        else:
            raise Http404
        content = (binary, mime)
        cache.set(key, content, 600)
    return HttpResponse(content[0], content_type=content[1])
