#!/usr/bin/env python3
"""
Sync CV entries from a Notion database into static JSON (cv/cv.json)
and downloaded media/certificates (cv/media/).

Shared Notion API and media helpers live in scripts/sync.py.
"""

from __future__ import annotations

import html
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path

CV_DIR = Path(__file__).resolve().parent
REPO_ROOT = CV_DIR.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from sync import (  # noqa: E402
    cleanup_orphaned_media,
    download_notion_file,
    extract_notion_page_id,
    get_credentials,
    normalize_uuid,
    notion_request,
    plain_text,
    query_all_pages,
)

DATA_FILE = CV_DIR / "cv.json"
MEDIA_DIR = CV_DIR / "media"
NOTION_VERSION = "2025-09-03"
LISTED_STATES = {"listed"}


@dataclass
class SyncContext:
    token: str
    cv_page_ids: set[str]
    relation_cache: dict[str, dict | None] = field(default_factory=dict)
    warned_ids: set[str] = field(default_factory=set)
    active_files: set[str] = field(default_factory=set)


# ── Property & Rich Text Helpers ─────────────────────────────────────────────

def get_title_from_page(page: dict) -> str:
    for prop in (page.get("properties") or {}).values():
        if prop.get("type") == "title":
            return plain_text(prop.get("title")).strip()
    return ""


def format_city_country(raw_place: str) -> str:
    parts = [p.strip() for p in raw_place.split(",") if p.strip()]
    if len(parts) >= 2 and parts[0].lower() != parts[-1].lower():
        return f"{parts[0]}, {parts[-1]}"
    return parts[0] if parts else ""


def get_prop_text(props: dict, name: str) -> str:
    prop = props.get(name)
    if not prop:
        return ""
    ptype = prop.get("type")
    if ptype == "title":
        return plain_text(prop.get("title")).strip()
    if ptype == "rich_text":
        return plain_text(prop.get("rich_text")).strip()
    if ptype == "select":
        sel = prop.get("select")
        return (sel.get("name") or "").strip() if sel else ""
    if ptype == "multi_select":
        return ", ".join((o.get("name") or "").strip() for o in (prop.get("multi_select") or []) if o.get("name"))
    if ptype == "url":
        return (prop.get("url") or "").strip()
    if ptype == "number":
        num = prop.get("number")
        return "" if num is None else str(num)
    if ptype == "place":
        place = prop.get("place") or {}
        return format_city_country((place.get("name") or place.get("address") or "").strip())
    return ""


def format_entity_inline_html(entity: dict, fallback_text: str) -> str:
    name = entity.get("name") or fallback_text
    full_name = entity.get("full_name") or ""
    logo = entity.get("logo")
    logo_html = f'<img class="cv-orglogo" src="{html.escape(logo, quote=True)}" alt="" />' if logo else ""
    attrs = ['class="cv-entity"', f'data-name="{html.escape(name, quote=True)}"']
    if full_name:
        safe_full = html.escape(full_name, quote=True)
        attrs.extend([f'data-full-name="{safe_full}"', f'title="{safe_full}"'])
    return f'<span {" ".join(attrs)}>{logo_html}{html.escape(name)}</span>'


def rich_text_to_html(rich_text: list[dict] | None, ctx: SyncContext) -> str:
    parts: list[str] = []
    for part in rich_text or []:
        text = part.get("plain_text", "")
        if not text:
            continue

        # Detect Notion page mentions, custom emojis, or internal Notion URLs
        target_id: str | None = None
        if part.get("type") == "mention":
            mention = part.get("mention") or {}
            mtype = mention.get("type")
            if mtype == "page":
                raw_id = (mention.get("page") or {}).get("id")
                target_id = normalize_uuid(raw_id) if raw_id else None
            elif mtype == "custom_emoji":
                emoji = mention.get("custom_emoji") or {}
                emoji_url = emoji.get("url")
                emoji_id = emoji.get("id") or ""
                emoji_name = emoji.get("name") or text.strip(":")
                if emoji_url and emoji_id:
                    local_path = download_notion_file(
                        emoji_url,
                        "emoji",
                        emoji_id,
                        MEDIA_DIR,
                        ctx.active_files,
                        max_width=128,
                        hash_len=8,
                        fallback_ext=".png",
                        raw_name=emoji_name,
                        user_agent="cv-sync/1.0",
                    )
                    alt = html.escape(f":{emoji_name}:" if emoji_name else text, quote=True)
                    parts.append(
                        f'<img class="custom-emoji" src="{html.escape(local_path, quote=True)}" alt="{alt}" />'
                    )
                    continue

        href = part.get("href") or ((part.get("text") or {}).get("link") or {}).get("url")
        if target_id is None and href:
            target_id = extract_notion_page_id(href)

        if target_id:
            if target_id in ctx.cv_page_ids:
                parts.append(html.escape(text).replace("\n", "<br>"))
            else:
                entity = fetch_entity_page(target_id, ctx)
                parts.append(
                    format_entity_inline_html(entity, text)
                    if entity and entity.get("name")
                    else html.escape(text).replace("\n", "<br>")
                )
            continue

        escaped = html.escape(text).replace("\n", "<br>")
        ann = part.get("annotations") or {}
        if ann.get("code"):
            escaped = f"<code>{escaped}</code>"
        if ann.get("bold"):
            escaped = f"<strong>{escaped}</strong>"
        if ann.get("italic"):
            escaped = f"<em>{escaped}</em>"
        if ann.get("strikethrough"):
            escaped = f"<s>{escaped}</s>"
        if ann.get("underline"):
            escaped = f"<u>{escaped}</u>"
        if href and not href.startswith("/"):
            escaped = f'<a href="{html.escape(href, quote=True)}" target="_blank" rel="noopener noreferrer">{escaped}</a>'
        parts.append(escaped)
    return "".join(parts)


def get_prop_html(props: dict, name: str, ctx: SyncContext) -> str:
    prop = props.get(name)
    if not prop:
        return ""
    if prop.get("type") in {"rich_text", "title"}:
        return rich_text_to_html(prop.get(prop["type"]), ctx).strip()
    return html.escape(get_prop_text(props, name))


# ── Files & Entities ─────────────────────────────────────────────────────────

def resolve_files_property(prop: dict | None, prefix: str, owner_id: str, ctx: SyncContext) -> list[dict]:
    if not prop or prop.get("type") != "files":
        return []
    items: list[dict] = []
    for fobj in prop.get("files") or []:
        name = (fobj.get("name") or "").strip()
        ftype = fobj.get("type")
        url: str | None = None
        if ftype == "file":
            raw_url = (fobj.get("file") or {}).get("url")
            if raw_url:
                url = download_notion_file(
                    raw_url, prefix, owner_id, MEDIA_DIR, ctx.active_files,
                    hash_len=8, fallback_ext=".bin", raw_name=name, user_agent="cv-sync/1.0",
                )
        elif ftype == "external":
            url = (fobj.get("external") or {}).get("url")
        if url:
            items.append({"name": name or Path(url).name, "url": url})
    return items


def fetch_entity_page(page_id: str, ctx: SyncContext) -> dict | None:
    norm_id = normalize_uuid(page_id)
    if norm_id not in ctx.relation_cache:
        try:
            page = notion_request(ctx.token, f"pages/{page_id}", notion_version=NOTION_VERSION)
            props = page.get("properties") or {}
            name = get_title_from_page(page)
            icon_url: str | None = None
            icon = page.get("icon") or {}
            if icon.get("type") == "file":
                raw_icon = (icon.get("file") or {}).get("url")
                if raw_icon:
                    icon_url = download_notion_file(
                        raw_icon, "logo", page_id, MEDIA_DIR, ctx.active_files,
                        hash_len=8, fallback_ext=".bin", raw_name=name, user_agent="cv-sync/1.0",
                    )
            elif icon.get("type") == "external":
                icon_url = (icon.get("external") or {}).get("url")
            ctx.relation_cache[norm_id] = {
                "id": page.get("id", page_id),
                "name": name,
                "full_name": get_prop_text(props, "full name"),
                "logo": icon_url,
            }
        except RuntimeError as exc:
            ctx.relation_cache[norm_id] = {"id": page_id, "name": "", "full_name": "", "logo": None}
            if norm_id not in ctx.warned_ids:
                ctx.warned_ids.add(norm_id)
                print(
                    f"  Warning: Could not resolve related page {page_id}. "
                    f"Make sure your Notion integration is connected to the related database. ({exc})",
                    file=sys.stderr,
                )
    return ctx.relation_cache[norm_id]


def resolve_relation_pages(prop: dict | None, ctx: SyncContext) -> list[dict]:
    if not prop or prop.get("type") != "relation":
        return []
    return [
        item
        for rel in (prop.get("relation") or [])
        if rel.get("id") and (item := fetch_entity_page(rel["id"], ctx))
    ]


# ── Entry Builder ────────────────────────────────────────────────────────────

def build_entry(page: dict, ctx: SyncContext) -> dict:
    props = page.get("properties") or {}
    page_id = page["id"]
    date_obj = (props.get("date") or {}).get("date") or {}

    return {
        "id": page_id,
        "title": get_prop_text(props, "title") or "Untitled",
        "title_es": get_prop_text(props, "title (ES)"),
        "section": get_prop_text(props, "section").lower(),
        "status": get_prop_text(props, "status").lower(),
        "company": resolve_relation_pages(props.get("company"), ctx),
        "city": get_prop_text(props, "city"),
        "date_start": date_obj.get("start"),
        "date_end": date_obj.get("end"),
        "duration": get_prop_text(props, "duration"),
        "score": get_prop_text(props, "score"),
        "prize": get_prop_text(props, "prize"),
        "field": get_prop_text(props, "field"),
        "web": get_prop_text(props, "web") or None,
        "description": get_prop_html(props, "description", ctx),
        "description_es": get_prop_html(props, "description (ES)", ctx),
        "activities": get_prop_html(props, "activities", ctx),
        "certificate": resolve_files_property(props.get("certificate"), "cert", page_id, ctx),
        "media": resolve_files_property(props.get("media"), "media", page_id, ctx),
        "last_edited": page.get("last_edited_time"),
    }


def main() -> None:
    token, db_id = get_credentials(REPO_ROOT, "NOTION_DATABASE_CV")
    print("Querying Notion CV database...")
    pages = query_all_pages(token, db_id, notion_version=NOTION_VERSION)

    listed_pages = [
        page for page in pages
        if get_prop_text(page.get("properties") or {}, "status").lower() in LISTED_STATES
    ]
    skipped = len(pages) - len(listed_pages)
    ctx = SyncContext(token=token, cv_page_ids={normalize_uuid(p["id"]) for p in pages})

    entries = [build_entry(page, ctx) for page in listed_pages]
    entries.sort(
        key=lambda e: (
            e["section"] or "zzz",
            0 if e["date_start"] else 1,
            "".join(chr(255 - ord(c)) for c in (e["date_start"] or "")),
            e["title"].lower(),
        )
    )

    removed_media = cleanup_orphaned_media(MEDIA_DIR, ctx.active_files)
    DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
    new_json = json.dumps({"entries": entries}, ensure_ascii=False, indent=2) + "\n"

    if DATA_FILE.is_file() and DATA_FILE.read_text(encoding="utf-8") == new_json:
        print(
            f"No changes in cv.json ({len(entries)} listed, {skipped} unlisted skipped, "
            f"{len(ctx.active_files)} local media files)."
        )
    else:
        DATA_FILE.write_text(new_json, encoding="utf-8")
        print(
            f"Wrote {DATA_FILE.relative_to(REPO_ROOT)}: {len(entries)} listed entries "
            f"({skipped} unlisted skipped, {len(ctx.active_files)} local media files, "
            f"{removed_media} orphaned media removed)."
        )


if __name__ == "__main__":
    main()
