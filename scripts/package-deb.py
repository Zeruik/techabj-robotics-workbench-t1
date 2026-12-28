"""Package the production web build on Linux without root privileges."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

version = json.loads(Path("package.json").read_text())["version"]
out = Path(".release/linux")
out.mkdir(parents=True, exist_ok=True)
deb = out / f"vekiro_{version}-1_all.deb"
desktop = """[Desktop Entry]
Type=Application
Name=Vekiro Robotics Workbench
Name[zh_CN]=Vekiro 维刻机器人工作台
Exec=vekiro
Icon=techabj-t1
Terminal=true
Categories=Development;Science;
Actions=Draft;Lab;Debug;

[Desktop Action Debug]
Name=Device console
Name[zh_CN]=设备调试台
Exec=vekiro-debug

[Desktop Action Draft]
Name=Draft
Exec=vekiro --draft

[Desktop Action Lab]
Name=Robotics Lab
Name[zh_CN]=机器人实验室
Exec=vekiro --lab
"""
required = {"brand/techabj-mark.svg", "brand/techabj-mark-light.svg", "brand/vekiro.png", "Draft-LICENSE.txt"}
required.update("robots/unitree-go2/" + part for part in [
    "LICENSE", "SOURCE.md", "go2_description.urdf",
    *[f"dae/{mesh}.dae" for mesh in "base hip thigh thigh_mirror calf calf_mirror foot".split()]
])

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp) / "package"
    os.umask(0o022)

    def write(name, data, mode=0o644):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data if isinstance(data, bytes) else data.encode())
        path.chmod(mode)

    dist = Path("dist")
    html = (dist / "index.html").read_text()
    for file in dist.rglob("*"):
        if file.is_symlink():
            raise ValueError(file)
        if file.is_dir():
            continue
        rel = file.relative_to(dist).as_posix()
        data = file.read_bytes()
        if rel in required:
            required.remove(rel)
            if data != (Path("public") / rel).read_bytes():
                raise ValueError("Stale " + rel)
        elif rel != "index.html" and not re.fullmatch(r"assets/(?:vendor-[\w-]+|index|rolldown-runtime|workspace\.worker|recording\.worker)-[\w-]+\.(js|css)", rel):
            raise ValueError("Unexpected " + rel)
        if re.search(rb"(?i)(?:[a-z]:[\\/]+users[\\/]|/home/[\w.-]+/|/Users/[\w.-]+/|gh[pousr]_\w{30})", data):
            raise ValueError("Check privacy: " + rel)
        write("usr/share/techabj-t1/www/" + rel, data)
    if required or not re.search(r"assets/index-[\w-]+\.js", html):
        raise ValueError("Incomplete build")
    write("usr/bin/techabj-t1", Path("scripts/linux-launcher.py").read_text().replace("@VERSION@", version), 0o755)
    write("usr/share/applications/techabj-t1.desktop", desktop)
    write("usr/bin/techabj-ros", Path("scripts/techabj-ros.py").read_text(), 0o755)
    write("usr/bin/techabj-debug", Path("scripts/techabj-debug.py").read_text(), 0o755)
    write("usr/share/techabj-t1/t1_io.py", Path("scripts/t1_io.py").read_text())
    write("usr/share/techabj-t1/vekiro_stream.py", Path("scripts/vekiro_stream.py").read_text())
    write("usr/share/applications/techabj-debug.desktop", """[Desktop Entry]
Type=Application
Name=Vekiro Device Console
Name[zh_CN]=Vekiro 维刻设备调试台
Exec=vekiro-debug
Icon=techabj-t1
Categories=Development;Science;
""")
    write("usr/share/icons/hicolor/scalable/apps/techabj-t1.svg", Path("public/brand/techabj-mark.svg").read_bytes())
    for alias, target in [("vekiro", "techabj-t1"), ("vekiro-debug", "techabj-debug"), ("vekiro-ros", "techabj-ros")]:
        (root / "usr/bin" / alias).symlink_to(target)
    licenses = ["LICENSE", "public/Draft-LICENSE.txt", "public/robots/unitree-go2/LICENSE",
                "public/robots/unitree-go2/SOURCE.md", "docs/licenses/urdf-loader.txt",
                *[f"node_modules/{pkg}/LICENSE" for pkg in ("three", "three-mesh-bvh", "fflate")]]
    licenses.extend(["node_modules/react/LICENSE", "node_modules/react-dom/LICENSE", "node_modules/scheduler/LICENSE", "node_modules/@mcap/core/LICENSE", "node_modules/@foxglove/cdr/LICENSE", "node_modules/@foxglove/crc/LICENSE.md", "node_modules/tslib/LICENSE.txt", "node_modules/heap-js/LICENSE", "node_modules/fzstd/LICENSE"])
    notices = [name + "\n" + Path(name).read_text() for name in licenses]
    notices.append(Path("node_modules/urdf-loader/README.md").read_text().split("# LICENSE")[-1])
    write("usr/share/doc/techabj-t1/copyright", "\n\n".join(notices))
    size = sum((p.stat().st_size + 1023) // 1024 for p in root.rglob("*") if p.is_file())
    write("DEBIAN/control", f"""Package: techabj-t1
Version: {version}-1
Section: science
Priority: optional
Architecture: all
Maintainer: TechABJ <126167075+Zeruik@users.noreply.github.com>
Installed-Size: {size}
Depends: python3 (>= 3.10), xdg-utils, python3-tk, python3-serial
Suggests: www-browser, modemmanager, can-utils
Homepage: https://github.com/Zeruik/vekiro
Description: Vekiro local URDF and ROS 2 robot design workbench
 Includes Draft, the Go2 model and Robotics Lab. Uses a WebGL 2 browser.
""")
    subprocess.run(["dpkg-deb", "--build", "--root-owner-group", "-Zxz", "-z6", root, deb], check=True)
(out / "SHA256SUMS-linux.txt").write_text(hashlib.sha256(deb.read_bytes()).hexdigest() + "  " + deb.name + "\n")
