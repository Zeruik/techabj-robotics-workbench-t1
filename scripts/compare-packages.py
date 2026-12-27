"""Compare the web app and shared notices inside two tested release artifacts."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import zipfile


def data_tar(deb):
    # Read dpkg-deb's ar container without extracting a tree or executing scripts.
    with deb.open("rb") as stream:
        if stream.read(8) != b"!<arch>\n":
            raise ValueError("Unexpected Debian package header")
        while header := stream.read(60):
            if len(header) != 60 or header[-2:] != b"`\n":
                raise ValueError("Truncated ar header")
            size = int(header[48:58])
            if not 0 <= size <= deb.stat().st_size:
                raise ValueError("Invalid ar member size")
            if header[:16].rstrip(b" /") == b"data.tar.xz":
                return io.BytesIO(stream.read(size))
            stream.seek(size + size % 2, 1)
    raise ValueError("Missing data.tar.xz")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def compare(portable, deb):
    version = json.loads(Path("package.json").read_text(encoding="utf-8"))["version"]
    root = f"Vekiro-v{version}-windows-x64/"
    if deb.name != f"vekiro_{version}-1_all.deb" or portable.name != root[:-1] + ".zip":
        raise ValueError("Expected both packages at the current version")
    with zipfile.ZipFile(portable) as archive:
        manifest = json.loads(archive.read(root + "manifest.json"))
        if manifest["version"] != version or manifest["name"] != root[:-1]:
            raise ValueError("Mismatched Windows manifest")
        for path, checksum in manifest["files"].items():
            if digest(archive.read(root + path)) != checksum:
                raise ValueError("Unexpected Windows file " + path)
        notices = {
            "LICENSE.txt": "LICENSE",
            "licenses/Draft.txt": "public/Draft-LICENSE.txt",
            "licenses/Unitree-Go2.txt": "public/robots/unitree-go2/LICENSE",
            "licenses/Unitree-source.md": "public/robots/unitree-go2/SOURCE.md",
            "licenses/urdf-loader.txt": "docs/licenses/urdf-loader.txt",
        }
        for file, source in notices.items():
            if archive.read(root + file) != Path(source).read_bytes():
                raise ValueError("Windows notice differs from source " + file)

    web = {}
    copyright_text = ""
    prefix = "usr/share/techabj-t1/www/"
    with tarfile.open(fileobj=data_tar(deb), mode="r:xz") as linux:
        for member in linux:
            path = member.name.removeprefix("./")
            if not member.isfile():
                continue
            if path.startswith(prefix):
                name = path.removeprefix(prefix)
                if name in web:
                    raise ValueError("Duplicate web file " + name)
                web[name] = digest(linux.extractfile(member).read())
            elif path == "usr/share/doc/techabj-t1/copyright":
                copyright_text = linux.extractfile(member).read().decode("utf-8")
    for source in notices.values():
        if source + "\n" + Path(source).read_text(encoding="utf-8") not in copyright_text:
            raise ValueError("Ubuntu notice missing or changed " + source)
    windows = manifest["embedded"]
    changed = sorted(name for name in windows.keys() | web.keys() if windows.get(name) != web.get(name))
    if changed:
        raise ValueError("Different web files " + ", ".join(changed))
    for path in ["index.html", "brand/vekiro.png", "robots/unitree-go2/go2_description.urdf"]:
        if path not in web:
            raise ValueError("Missing web application file " + path)
    print(f"Vekiro {version} matches across Windows and Ubuntu. {len(web)} web files, {len(notices)} notices.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: python scripts/compare-packages.py Windows.zip Ubuntu.deb")
    compare(Path(sys.argv[1]), Path(sys.argv[2]))
