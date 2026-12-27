"""Static analysis of Draft Cheetah variants. Requires the Draft environment."""
from __future__ import annotations

import contextlib
import io
import math
import os
from pathlib import Path

os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
os.environ.setdefault('OMP_NUM_THREADS', '1')

import mujoco as mj
import numpy as np
import yaml

from draft.generation.generator import RobotGenerator
from draft.generation.mjcf_assets import load_model
from draft.lineup import machines

LEGS = ('fl', 'fr', 'rl', 'rr')
PRESET = yaml.safe_load((machines.VARIANTS_DIR / 'cheetah.yaml').read_text(encoding='utf-8'))
ROBOT = RobotGenerator(machines.ROBOT_DIR)


def statics(folder: Path, hip_pitch=0.5, knee=-1.0) -> dict:
    """Set qdot = qddot = 0 and balance the free base with four vertical forces.

    Minimum norm selects equal left/right loads on this symmetric machine.
    The remaining generalized forces are net torques, without friction credit.
    """
    m = load_model(folder / 'quadruped.xml')
    d = mj.MjData(m)
    for leg in LEGS:
        for role, angle in [('hip_roll', 0), ('hip_pitch', hip_pitch), ('knee', knee)]:
            d.joint(f'{leg}_{role}').qpos[0] = angle
    mj.mj_forward(m, d)
    foot = [f'{leg}_lower_leg_link_sphere' for leg in LEGS]
    ground = np.array([d.geom(name).xpos[2] - m.geom(name).size[0] for name in foot])
    if np.ptp(ground) > 1e-7:
        raise ValueError('The feet are not coplanar')
    d.qpos[2] -= ground.mean()
    mj.mj_forward(m, d)
    # Vertical force through the foot sphere centre has the same moment as
    # at its bottom point. No tangential force and no external payload.
    J = np.empty((4, m.nv))
    for i, leg in enumerate(LEGS):
        jac = np.zeros((3, m.nv))
        mj.mj_jacSite(m, d, jac, None, m.site(f'{leg}_foot').id)
        J[i, :] = jac[2]
    normal = np.linalg.lstsq(J[:, :6].T, d.qfrc_bias[:6], rcond=None)[0]
    tau = d.qfrc_bias - J.T @ normal
    if np.min(normal) < 0 or np.max(np.abs(tau[:6])) > 1.e-6:
        raise ValueError('No physical vertical support solution')

    def joint_moments(role):
        return [abs(float(tau[m.joint(f'{leg}_{role}').dofadr[0]])) for leg in LEGS]

    knees = joint_moments('knee')
    gid = m.geom('torso_link_mesh').id
    mid = m.geom_dataid[gid]
    start, size = m.mesh_vertadr[mid], m.mesh_vertnum[mid]
    vertices = m.mesh_vert[start:start+size] @ d.geom_xmat[gid].reshape(3, 3).T
    return {
        'xml_mass_kg': round(float(m.body_mass.sum()), 6),
        'torso_origin_mm': round(float(d.body('torso_link').xpos[2]) * 1000, 3),
        'torso_width_mm': round(float(np.ptp(vertices[:, 1])) * 1000, 2),
        'foot_dx_mm': round(float(d.site('fl_foot').xpos[0] - d.joint('fl_hip_pitch').xanchor[0]) * 1000, 4),
        'hip_pitch_rad': round(hip_pitch, 6),
        'knee_rad': round(knee, 6),
        'front_foot_N': round(float(normal[0]), 4),
        'rear_foot_N': round(float(normal[2]), 4),
        'front_knee_Nm': round(knees[0], 5),
        'rear_knee_Nm': round(knees[2], 5),
        'peak_knee_Nm': round(max(knees), 5),
        'peak_hip_pitch_Nm': round(max(joint_moments('hip_pitch')), 5),
        'peak_hip_roll_Nm': round(max(joint_moments('hip_roll')), 5),
        'base_residual': float(np.max(np.abs(tau[:6]))),
        'contacts_without_floor': int(d.ncon),
    }


def describe(folder: Path) -> dict:
    r = yaml.safe_load((folder / 'feasibility_report.yaml').read_text(encoding='utf-8'))
    p = yaml.safe_load((folder / 'parameters_resolved.yaml').read_text(encoding='utf-8'))
    return {
        'thigh_mm': round(p['upper_leg_link_length'] * 1000),
        'shank_mm': round(p['lower_leg_link_length'] * 1000),
        'input_width_mm': round(p['torso_ly'] * 1000),
        'mass_kg': r['total_mass_kg'], 'links_kg': r['mass_kg']['link'],
        'motors_kg': r['mass_kg']['motor'], 'torso_kg': r['mass_kg']['torso'],
        'L_mass_kg': r['actuator_checks']['classes']['L']['mass_kg'],
        'anchor': r['actuator_checks']['classes']['L']['anchor'],
        'warnings': len(r['warnings']),
        'mass_checks': {i['quantity']: i['status'] for i in r['mass_composition_check']['checks']},
        'packing_pairs': r['actuator_packing']['n_overlapping_pairs'],
        'neutral_pairs': r['actuator_packing']['n_neutral_pose_pairs'],
        **statics(folder),
    }


def generate(folder: Path, **changes) -> dict:
    overrides = {**PRESET, **changes}
    with contextlib.redirect_stdout(io.StringIO()):
        ROBOT.generate(folder, params_override=overrides)
    (folder / 'parameters_from_gui.yaml').write_text(
        yaml.safe_dump(overrides, sort_keys=False), encoding='utf-8')
    return describe(folder)


def centred(folder: Path, u: int, l: int) -> dict:
    """Same hip-to-foot vertical span as the fixed-angle pose, but zero fore/aft offset."""
    height = (u + l) * math.cos(0.5)
    hip = math.acos((height**2 + u**2 - l**2) / (2 * height * u))
    flexion = math.acos((height**2 - u**2 - l**2) / (2 * u * l))
    return statics(folder, hip, -flexion)
