"""Compare CadQuery/OpenCascade with Manifold on the same representative job:
a U-shaped straight track with four connector pockets, exported as a mesh.

    pip install cadquery manifold3d && python benchmarks/engine_benchmark.py
"""
import statistics
import tempfile
import time

import cadquery as cq
import manifold3d as m3

L, W, WALL, BASE, H = 150.0, 60.0, 2.4, 4.0, 8.0
KEY = [(-1, -4), (5, -4), (5, -7.5), (10, -7.5), (10, 7.5), (5, 7.5), (5, 4), (-1, 4)]
POCKETS = [(0, 15, 1), (0, -15, 1), (L, 15, -1), (L, -15, -1)]


def cadquery():
    body = cq.Workplane().box(L, W + 2 * WALL, BASE + H, centered=(False, True, False))
    body = body.cut(cq.Workplane().box(L, W, H, centered=(False, True, False)).translate((0, 0, BASE)))
    for x, y, d in POCKETS:
        body = body.cut(cq.Workplane().polyline([(x + d * a, y + b) for a, b in KEY]).close().extrude(2.2))
    with tempfile.NamedTemporaryFile(suffix=".stl") as f:
        cq.exporters.export(body, f.name, tolerance=0.05)
    return body.val().Volume()


def manifold():
    body = m3.Manifold.cube((L, W + 2 * WALL, BASE + H)).translate((0, -W / 2 - WALL, 0))
    body -= m3.Manifold.cube((L + 2, W, H + 1)).translate((-1, -W / 2, BASE))
    for x, y, d in POCKETS:
        pts = [(x + d * a, y + b) for a, b in KEY][::d]
        body -= m3.Manifold.extrude(m3.CrossSection([pts]), 3.2).translate((0, 0, -1))
    body.to_mesh()
    return body.volume()


for fn in (cadquery, manifold):
    fn()  # warm up
    times = []
    for _ in range(10):
        t = time.perf_counter()
        v = fn()
        times.append((time.perf_counter() - t) * 1000)
    print(f"{fn.__name__:9s} median {statistics.median(times):8.2f} ms   volume {v:.1f} mm3")
