"""Placeholder ID card and camera images for the demo review queue.

They are clearly marked samples: no college name or design is copied, and a drawn silhouette
stands in for the photo, so the demo never ships real people's photos or look-alike ID documents.
"""
import io

from PIL import Image, ImageDraw, ImageFont


def _font(size, bold=False):
    for name in (("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"), "arial.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _silhouette(d, box, bg=(214, 222, 235), fg=(120, 134, 160)):
    x0, y0, x1, y1 = (int(v) for v in box)
    w, h = x1 - x0, y1 - y0
    tile = Image.new("RGB", (w, h), bg)
    t = ImageDraw.Draw(tile)
    t.ellipse((w * .3, h * .14, w * .7, h * .56), fill=fg)
    t.ellipse((w * .12, h * .62, w * .88, h * 1.25), fill=fg)
    d._image.paste(tile, (x0, y0))


def id_card_png(name, number, programme, staff=False, valid=None) -> bytes:
    img = Image.new("RGB", (860, 540), (250, 250, 247))
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, 860, 110), fill=(70, 78, 92))
    d.text((32, 24), "SAMPLE ID CARD", font=_font(30, True), fill="white")
    d.text((32, 68), ("Staff" if staff else "Student") + " card, demo data only", font=_font(20), fill=(232, 163, 23))
    _silhouette(d, (40, 140, 240, 400))
    y = 150
    for label, val in [("Name", name), ("Employee No." if staff else "PRN", number),
                       ("Department" if staff else "Programme", programme or ""), ("Valid upto", valid or "")]:
        if not val:
            continue
        d.text((280, y), label, font=_font(18), fill=(110, 110, 110))
        d.text((280, y + 24), str(val), font=_font(28, True), fill=(20, 20, 20))
        y += 74
    d.rectangle((0, 500, 860, 540), fill=(70, 78, 92))
    d.text((32, 508), "Not a real identity document", font=_font(16), fill="white")
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()


def camera_png(turn: int) -> bytes:
    img = Image.new("RGB", (480, 360), (52, 58, 70))
    d = ImageDraw.Draw(img)
    shift = 40 if turn else 0
    _silhouette(d, (140 + shift, 40, 340 + shift, 360), bg=(52, 58, 70), fg=(150, 160, 180))
    d.text((16, 14), "Camera photo " + ("(head turned)" if turn else "(looking straight)"), font=_font(16), fill="white")
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=True)
    return buf.getvalue()
