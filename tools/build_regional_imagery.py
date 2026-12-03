"""UK-wide Sentinel-2 true-colour mosaic (AWS open data, Copernicus licence), low resolution (400 m/pixel), in the game's local frame.
Used as the ground when the aircraft is high up. Reads only the small overview layers of each scene, picking the clearest recent summer scenes."""
import json, os, re, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image
import rasterio
from rasterio.warp import reproject, Resampling, transform_bounds
from rasterio.transform import from_origin
sys.path.insert(0, os.path.dirname(__file__))
from build_geodata import LOCAL, overview_for

B = "https://sentinel-cogs.s3.us-west-2.amazonaws.com"
HALF, STEP = 700000.0, 400.0
N = int(2 * HALF / STEP)
OUT = os.path.join(os.path.dirname(__file__), "..", "public", "data", "scot")

def ls(prefix):
    x = urllib.request.urlopen(f"{B}/?list-type=2&prefix={prefix}&delimiter=/", timeout=40).read().decode()
    return re.findall(r"<Prefix>([^<]*)</Prefix>", x)[1:]

def scene_cc(sc):
    name = sc.rstrip("/").split("/")[-1]
    try:
        j = json.load(urllib.request.urlopen(f"{B}/{sc}{name}.json", timeout=40))
        return j["properties"].get("eo:cloud_cover", 100), sc
    except Exception:
        return None

def square_scenes(zone, band, sq):
    out = []
    for y in (2025, 2024):
        for m in (5, 6, 7, 8, 9):
            try: out += ls(f"sentinel-s2-l2a-cogs/{zone}/{band}/{sq}/{y}/{m}/")
            except Exception: pass
    return out

def main():
    tf = from_origin(-HALF, HALF, STEP, STEP)
    lvl = overview_for(dict(step=STEP), 10)
    img = np.zeros((3, N, N), np.float32); have = np.zeros((N, N), bool)
    jobs = []
    for zone in (29, 30, 31):
        for band in ("U", "V"):
            for sq in ls(f"sentinel-s2-l2a-cogs/{zone}/{band}/"):
                jobs.append((zone, band, sq.rstrip("/").split("/")[-1]))
    print("squares", len(jobs), flush=True)
    def pick(job):
        zone, band, sq = job
        scenes = square_scenes(zone, band, sq)
        if not scenes: return None
        try:
            with rasterio.open(f"{B}/{scenes[0]}TCI.tif") as s0:
                l, b, r, t = transform_bounds(s0.crs, LOCAL, *s0.bounds)
        except Exception as e:
            return None
        if r < -HALF or l > HALF or t < -HALF or b > HALF: return None
        ccs = sorted(c for c in map(scene_cc, scenes) if c)
        if not ccs: return None
        print("tile", zone, band, sq, "best cloud", round(ccs[0][0], 1), flush=True)
        return (zone, band, sq, [sc for cc, sc in ccs[:3]], ccs[0][0])
    with ThreadPoolExecutor(16) as ex: picks = [p for p in ex.map(pick, jobs) if p]
    print("tiles", len(picks), flush=True)
    for rnd in range(3):
        for zone, band, sq, scs, cc in picks:
            if rnd >= len(scs): continue
            url = f"/vsicurl/{B}/{scs[rnd]}TCI.tif"
            try:
                with rasterio.open(url, overview_level=lvl) as src:
                    for c in range(3):
                        tmp = np.zeros((N, N), np.float32)
                        reproject(rasterio.band(src, c + 1), tmp, src_transform=src.transform, src_crs=src.crs, dst_transform=tf, dst_crs=LOCAL,
                                  resampling=Resampling.average, src_nodata=0, dst_nodata=0)
                        m = (tmp > 0) & ~have
                        img[c][m] = tmp[m]
                    have |= img[0] > 0
                print("round", rnd, sq, int(have.sum()), flush=True)
            except Exception as e:
                print("fail", sq, e, flush=True)
    out = np.clip(255 * (img / 255.0) ** 0.85 * 1.08, 0, 255).astype(np.uint8)
    os.makedirs(OUT, exist_ok=True)
    Image.fromarray(np.transpose(out, (1, 2, 0)), "RGB").save(os.path.join(OUT, "regional_sat.jpg"), quality=80, optimize=True)
    json.dump(dict(half=HALF, n=N, step=STEP), open(os.path.join(OUT, "regional_sat.json"), "w"))
    print("done", os.path.getsize(os.path.join(OUT, "regional_sat.jpg")) // 1024, "KB", flush=True)

if __name__ == "__main__":
    main()
