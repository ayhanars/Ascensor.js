"""Modular Connection Standard (MCS).

Every joint is made of two end faces that butt together and two loose keys.
Each face has two identical pockets in its underside, one per key, placed
10 mm either side of the centre line whatever the track width, so every end fits
every other. (In MCS-1 they sat at a quarter of the width, so only tracks of one
width joined.) Because both faces are mirror-symmetric, any
end mates with any other end: a left curve is a right curve turned around.

Pockets always sit on the ground plane (z = 0), even for raised track, because
raised modules are solid down to the ground there. So every joint is assembled
the same way and every module prints flat without supports.

Storage grids (see garage.py) use the same key and pocket in their backs, one in
the middle of each compartment edge. On a wall, the wall holds the keys in.

The key is always nominal size. Fit is adjusted by growing the pocket, so keys
stay interchangeable between projects that use different tolerances.

Printed projects depend on these numbers. Never edit a released version: add a
new `Standard` and keep the old one, since designs record the one they use.
"""

from dataclasses import dataclass

import manifold3d as m3

from .errors import ParameterError


@dataclass(frozen=True)
class Standard:
    version: str
    base_thickness: float  # floor under the driving surface at elevation 0
    pocket_depth: float
    key_height: float
    neck_half_width: float
    head_half_width: float
    neck_half_length: float
    key_half_length: float
    key_offset: float | None = None  # from the centre line; None: a quarter of the width


MCS_1 = Standard("MCS-1", 4.0, 2.2, 1.9, 4.0, 7.5, 5.0, 10.0)
MCS_2 = Standard("MCS-2", 4.0, 2.2, 1.9, 4.0, 7.5, 5.0, 10.0, 10.0)
STANDARDS = {s.version: s for s in (MCS_1, MCS_2)}
CURRENT = MCS_2

# Gap per side in mm. Starting points only: not yet confirmed by test prints.
FIT_PRESETS = {"tight": 0.10, "standard": 0.18, "loose": 0.28}
MIN_CLEARANCE, MAX_CLEARANCE = 0.0, 0.6


def clearance_for(preset: str, custom: float | None = None) -> float:
    if preset == "custom":
        if custom is None or not MIN_CLEARANCE <= custom <= MAX_CLEARANCE:
            raise ParameterError(
                "fit", f"Custom fit must be between {MIN_CLEARANCE} and {MAX_CLEARANCE} mm."
            )
        return custom
    if preset not in FIT_PRESETS:
        raise ParameterError("fit", f"Unknown fit '{preset}'.")
    return FIT_PRESETS[preset]


def _outline(std: Standard, grow: float) -> m3.CrossSection:
    """The I-shaped key outline, optionally grown by the fit clearance."""
    nw, hw = std.neck_half_width + grow, std.head_half_width + grow
    nl, kl = std.neck_half_length - grow, std.key_half_length + grow
    return m3.CrossSection(
        [[(-kl, -hw), (-nl, -hw), (-nl, -nw), (nl, -nw), (nl, -hw), (kl, -hw),
          (kl, hw), (nl, hw), (nl, nw), (-nl, nw), (-nl, hw), (-kl, hw)]]
    )  # fmt: skip


def key(std: Standard = CURRENT) -> m3.Manifold:
    return m3.Manifold.extrude(_outline(std, 0.0), std.key_height)


def key_offsets(width: float, std: Standard = CURRENT) -> tuple[float, float]:
    offset = std.key_offset or width / 4
    return -offset, offset


def pocket(x: float, y: float, heading_deg: float, clearance: float, std: Standard = CURRENT) -> m3.Manifold:
    """Cutter for a single pocket whose key crosses the face at (x, y)."""
    cutter = m3.Manifold.extrude(_outline(std, clearance), std.pocket_depth + 1)
    return cutter.rotate((0, 0, heading_deg)).translate((x, y, -1))


def pockets(
    x: float, y: float, heading_deg: float, width: float, clearance: float, std: Standard = CURRENT
) -> m3.Manifold:
    """Cutter for the two pockets of an end face at (x, y)."""
    cutter = pocket(0, 0, 0, clearance, std)
    pair = m3.Manifold.batch_boolean(
        [cutter.translate((0, o, 0)) for o in key_offsets(width, std)], m3.OpType.Add
    )
    return pair.rotate((0, 0, heading_deg)).translate((x, y, 0))
