"""Writes checked STL / 3MF files, the assembly guide and the ZIP package."""

import io
import json
import re
import zipfile
from collections.abc import Callable
from xml.sax.saxutils import escape

import manifold3d as m3
import numpy as np
import trimesh

from . import mcs
from .design import Design, Part, Result, compile_design, summary
from .guide import assembly_guide


class ExportError(Exception):
    """The design can't be exported; the message is shown to the user."""


def mesh_of(solid: m3.Manifold) -> tuple[np.ndarray, np.ndarray]:
    # Drop features far below print resolution so that rounding to 32-bit
    # floats in the file can't collapse triangles.
    mesh = solid.simplify(0.002).to_mesh()
    return np.asarray(mesh.vert_properties)[:, :3].astype(np.float32), np.asarray(mesh.tri_verts)


def stl_bytes(verts: np.ndarray, tris: np.ndarray) -> bytes:
    corners = verts[tris]
    normal = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
    records = np.zeros(len(tris), dtype=[("n", "<f4", 3), ("v", "<f4", (3, 3)), ("a", "<u2")])
    records["n"], records["v"] = normal, corners
    return b"Modular Print Studio".ljust(80, b"\0") + np.uint32(len(tris)).tobytes() + records.tobytes()


def check_stl(data: bytes, part: Part) -> None:
    """Re-read the finished file and confirm it is a sound, closed solid."""
    mesh = trimesh.load(io.BytesIO(data), file_type="stl")
    expected = part.solid.volume()
    problems = []
    if not mesh.is_watertight:
        problems.append("the surface is not closed")
    if not mesh.is_winding_consistent:
        problems.append("some faces point the wrong way")
    if abs(mesh.volume - expected) > max(0.001 * expected, 0.5):
        problems.append("the volume is wrong")
    if not np.allclose(mesh.extents, part.size, atol=0.02):
        problems.append("the size is wrong")
    if problems:
        raise ExportError(f"{part.label} failed its quality check: {', '.join(problems)}.")


def threemf_bytes(title: str, parts: list[tuple[Part, np.ndarray, np.ndarray]]) -> bytes:
    """One object per distinct part, repeated in the build as often as needed."""
    objects, items = [], []
    x = y = row = 0.0
    for i, (part, verts, tris) in enumerate(parts, 1):
        v = "".join(f'<vertex x="{a:.5f}" y="{b:.5f}" z="{c:.5f}"/>' for a, b, c in verts.tolist())
        t = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in tris.tolist())
        objects.append(f'<object id="{i}" type="model" name="{escape(part.name)}"><mesh><vertices>{v}</vertices><triangles>{t}</triangles></mesh></object>')
        w, d, _ = part.size
        for _ in range(part.count):
            if x and x + w > 1000:
                x, y, row = 0.0, y + row + 5, 0.0
            items.append(f'<item objectid="{i}" transform="1 0 0 0 1 0 0 0 1 {x:.3f} {y:.3f} 0"/>')
            x, row = x + w + 5, max(row, d)
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        f'<metadata name="Title">{escape(title)}</metadata><metadata name="Application">Modular Print Studio</metadata>'
        f"<resources>{''.join(objects)}</resources><build>{''.join(items)}</build></model>"
    )
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
        z.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        z.writestr("3D/3dmodel.model", model)
    return out.getvalue()


def folder_name(name: str) -> str:
    return re.sub(r"[^\w-]+", "-", name).strip("-_")[:60] or "track-project"


def package(name: str, design: Design, on_status: Callable[[str], None] = lambda s: None) -> tuple[bytes, dict]:
    """Build the full download. Raises ExportError rather than ship a bad part."""
    on_status("processing")
    result: Result = compile_design(design)
    if not design.modules:
        raise ExportError("Add at least one piece first.")
    if not result.ok:
        raise ExportError(next((i.message for i in result.issues if i.severity == "error"), "Everything in this design is already printed."))
    meshes = [(p, *mesh_of(p.solid)) for p in result.parts]
    files = [(p, stl_bytes(v, t)) for p, v, t in meshes]

    on_status("validating")
    for part, data in files:
        check_stl(data, part)

    root, out = folder_name(name), io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for part, data in files:
            z.writestr(f"{root}/STL/{part.name}{f'_x{part.count}' if part.count > 1 else ''}.stl", data)
        z.writestr(f"{root}/3MF/project.3mf", threemf_bytes(name, meshes))
        z.writestr(f"{root}/Documentation/assembly-guide.pdf", assembly_guide(name, design, result))
        z.writestr(f"{root}/project-config.json", json.dumps({"name": name, "design": design.model_dump()}, indent=2, ensure_ascii=False))
    return out.getvalue(), summary(result)


COUPON_CLEARANCES = [0.05, 0.10, 0.18, 0.28, 0.40]


def fit_test() -> bytes:
    """A small print that shows which fit setting suits a printer.

    A bar with one connector pocket per clearance, marked with 1-5 dots on the
    top, and a single key to try in each.
    """
    std, pitch = mcs.CURRENT, 20.0
    bar = m3.Manifold.cube((pitch * len(COUPON_CLEARANCES), 16, std.base_thickness))
    cuts = []
    for i, c in enumerate(COUPON_CLEARANCES):
        centre = pitch * (i + 0.5)
        # Reuse the real pocket cutter; the two pockets sit at +/- width / 4.
        both = mcs.pockets(0, 0, 90, 400, c, std).translate((centre + 100, 16, 0))
        window = m3.Manifold.cube((pitch, 40, 20)).translate((pitch * i, -10, -10))
        cuts.append(both ^ window)
        for d in range(i + 1):
            cuts.append(m3.Manifold.cylinder(2, 0.8, 0.8, 16).translate((centre + (d - i / 2) * 2.8, 3, std.base_thickness - 0.6)))
    bar = bar - m3.Manifold.batch_boolean(cuts, m3.OpType.Add)
    key = mcs.key(std).translate((std.key_half_length, std.head_half_width, 0))
    parts = [Part("fit_test_bar", "Fit test bar", bar, 1), Part("connector_key", "Connector key", key, 1)]
    text = "MODULAR PRINT STUDIO - FIT TEST\n\nPrint both files flat, exactly as they load. Turn the bar over and push the key\ninto each pocket. Pick the pocket that goes in by hand and stays put.\n\nDots  Gap per side  Setting\n"
    presets = {v: k for k, v in mcs.FIT_PRESETS.items()}
    for i, c in enumerate(COUPON_CLEARANCES, 1):
        text += f"{i}     {c:.2f} mm       {presets.get(c, 'custom').capitalize()}\n"
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for part in parts:
            data = stl_bytes(*mesh_of(part.solid))
            check_stl(data, part)
            z.writestr(f"fit-test/{part.name}.stl", data)
        z.writestr("fit-test/README.txt", text)
    return out.getvalue()
