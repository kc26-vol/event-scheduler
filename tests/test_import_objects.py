import hashlib

import pytest

from scripts.import_objects import plan


def test_import_preserves_content_addressed_avatar_keys(tmp_path):
    uploads = tmp_path / "uploads"
    uploads.mkdir()
    content = b"synthetic portrait"
    digest = hashlib.sha256(content).hexdigest()
    avatar = uploads / f"avatar-{digest}.png"
    avatar.write_bytes(content)
    assert plan(tmp_path) == ([(avatar, f"uploads/{avatar.name}")], [])
    avatar.write_bytes(b"a different image")
    with pytest.raises(ValueError, match="checksum"):
        plan(tmp_path)
