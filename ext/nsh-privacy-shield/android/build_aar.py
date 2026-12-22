"""Build the checked-in, deterministic privacy helper AAR using the Android 35 SDK."""
import io
import os
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent


def archive(entries):
    buf = io.BytesIO()
    with ZipFile(buf, "w") as out:
        for name, data in sorted(entries):
            info = ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.external_attr = 0o100644 << 16
            out.writestr(info, data, compress_type=ZIP_DEFLATED)
    return buf.getvalue()


if __name__ == "__main__":
    sdk = os.environ.get("ANDROID_HOME") or os.environ["ANDROID_SDK_ROOT"]
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp)
        subprocess.run(["javac", "--release", "8", "-g:none", "-cp",
                        str(Path(sdk) / "platforms/android-35/android.jar"),
                        "-d", str(out), *sorted(map(str, (HERE / "java").rglob("*.java")))], check=True)
        classes = archive([(p.relative_to(out).as_posix(), p.read_bytes()) for p in out.rglob("*.class")])
        result = archive([("AndroidManifest.xml", (HERE / "AndroidManifest.xml").read_bytes()),
                          ("classes.jar", classes)])
        (HERE / "nsh-privacy-shield.aar").write_bytes(result)
