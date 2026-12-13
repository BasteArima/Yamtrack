"""Audience checks shared by people, published boards and their image endpoints."""


def participates(person):
    """Honor the existing master switch even after opt-in."""
    return (
        person.is_active
        and person.is_public
        and person.social_audience in ("members", "public")
    )


def visible(person, viewer):
    """Allow owners to preview a private profile."""
    return person.pk == viewer.pk or (
        participates(person)
        and (viewer.is_authenticated or person.social_audience == "public")
    )


def published_to(person, viewer, payload):
    """Hide an entire publication if any of its categories has since been hidden."""
    if viewer.pk == person.pk:
        return True
    if not visible(person, viewer):
        return False
    enabled = {*person.get_enabled_media_types(viewer=viewer), "mixed", "custom", ""}
    return payload["type"] in enabled and all(
        card["type"] in enabled for card in payload["cards"].values()
    )
