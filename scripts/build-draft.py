"""Run with Draft's Python, with davidhnguyen2000/draft 3b03e14 installed editable."""
import json
import tempfile
from pathlib import Path

import mujoco as mj
import numpy as np

import draft_study as study

def inertial(body):
    rot = np.empty(9)
    mj.mju_quat2Mat(rot, body.iquat)
    rot = rot.reshape(3, 3)
    tensor = rot @ np.diag(body.inertia) @ rot.T
    if np.max(np.abs(tensor - np.diag(tensor.diagonal()))) > 1e-9:
        raise ValueError("Non-axial inertia")
    return np.round([body.mass[0], *body.ipos, *tensor.diagonal()], 11).tolist()

def build():
    out = {}
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        for u in range(200, 321, 10):
            for l in range(180, 301, 10):
                r = study.generate(folder, upper_leg_link_length=u/1000, lower_leg_link_length=l/1000)
                c = study.centred(folder, u, l)
                m = study.load_model(folder / "quadruped.xml")
                if not out:
                    out["base"] = {m.body(i).name: inertial(m.body(i)) for i in range(1,m.nbody)
                                   if "leg_link" not in m.body(i).name and "pitch_link" not in m.body(i).name}
                if l == 180:
                    out[f"pitch-{u}"] = {leg: inertial(m.body(leg + "_pitch_link")) for leg in study.LEGS}
                def pose(p):
                    return [p[k] for k in ["hip_pitch_rad","knee_rad","peak_knee_Nm","peak_hip_pitch_Nm","peak_hip_roll_Nm","foot_dx_mm"]]
                out[f"{u}-{l}"] = dict(upper=inertial(m.body("fl_upper_leg_link")),
                    lower=inertial(m.body("fl_lower_leg_link")), mass=r["xml_mass_kg"],
                    height=r["torso_origin_mm"], poses=[pose(r),pose(c)],
                    flags=[v for v in r["mass_checks"].values() if v!="ok"])
    (Path(__file__).resolve().parents[1]/"src/core/draft-data.json").write_text(
        json.dumps(out,separators=(",",":")),encoding="utf-8")
    print("Draft designs",sum("mass" in r for r in out.values()))

if __name__=="__main__":
    build()
