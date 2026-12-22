"""GLB validation from blender-mcp-sandbox/pull_glb.py, kept inside the agent."""
import json, re, struct
MAX_JSON_MB = 32
LINK_RE = re.compile(r"^\s*([a-z][a-z0-9+.-]*://|data:|file:|blob:|javascript:)", re.IGNORECASE)
ALLOWED_EXTENSIONS = {
    # what Blender's glTF exporter writes, plus the web compression formats
    "KHR_materials_emissive_strength", "KHR_materials_transmission", "KHR_materials_ior", "KHR_materials_specular",
    "KHR_materials_volume", "KHR_materials_clearcoat", "KHR_materials_sheen", "KHR_materials_anisotropy",
    "KHR_materials_dispersion", "KHR_materials_iridescence", "KHR_materials_unlit", "KHR_materials_variants",
    "KHR_texture_transform", "KHR_lights_punctual", "KHR_mesh_quantization", "KHR_draco_mesh_compression",
    "KHR_texture_basisu", "KHR_animation_pointer", "EXT_meshopt_compression", "EXT_mesh_gpu_instancing",
    "EXT_texture_webp",
}
IMAGE_MAGIC = {
    "image/png": lambda b: b.startswith(b"\x89PNG\r\n\x1a\n"),
    "image/jpeg": lambda b: b.startswith(b"\xff\xd8\xff"),
    "image/webp": lambda b: len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WEBP",
}
CHUNK_JSON, CHUNK_BIN = 0x4E4F534A, 0x004E4942


class Rejected(Exception):
    pass


def check_glb(data: bytes) -> str:
    """Raise Rejected unless `data` is a self-contained binary glTF 2.0 file. Returns a short summary."""
    if len(data) < 20:
        raise Rejected("too short to be a GLB")
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    if magic != b"glTF":
        raise Rejected("not a GLB (missing the 'glTF' header)")
    if version != 2:
        raise Rejected(f"glTF version {version}, expected 2")
    if length != len(data):
        raise Rejected(f"declared length {length} doesn't match file size {len(data)}")

    chunks, pos = [], 12
    while pos < len(data):
        if pos + 8 > len(data):
            raise Rejected("truncated chunk header")
        clen, ctype = struct.unpack_from("<II", data, pos)
        start, end = pos + 8, pos + 8 + clen
        if end > len(data):
            raise Rejected("chunk runs past the end of the file")
        chunks.append((ctype, start, end))
        pos = end
    if not chunks or chunks[0][0] != CHUNK_JSON:
        raise Rejected("first chunk isn't JSON")
    if len(chunks) > 2 or (len(chunks) == 2 and chunks[1][0] != CHUNK_BIN):
        raise Rejected("unexpected extra chunks (only JSON and one BIN are allowed)")
    js, je = chunks[0][1], chunks[0][2]
    if je - js > MAX_JSON_MB * 1024 * 1024:
        raise Rejected("JSON chunk too large")
    try:
        gltf = json.loads(data[js:je].decode("utf-8").rstrip(" \x00"))
    except (UnicodeDecodeError, ValueError) as e:
        raise Rejected(f"JSON chunk isn't valid JSON ({e})") from None
    if not isinstance(gltf, dict) or str((gltf.get("asset") or {}).get("version")) != "2.0":
        raise Rejected("asset.version isn't 2.0")
    bin_bytes = data[chunks[1][1]:chunks[1][2]] if len(chunks) == 2 else b""

    def walk(node, path="$"):
        if isinstance(node, dict):
            for k, v in node.items():
                if k == "uri":
                    raise Rejected(f"refers to an outside file or link at {path}.uri (export with everything packed in)")
                walk(v, f"{path}.{k}")
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, f"{path}[{i}]")
        elif isinstance(node, str) and LINK_RE.match(node):
            raise Rejected(f"contains a link-like string at {path}: {node[:60]!r}")
    walk(gltf)

    unknown = set(gltf.get("extensionsUsed", []) or []) - ALLOWED_EXTENSIONS
    if unknown:
        raise Rejected(f"uses glTF extensions not on the allowed list: {', '.join(sorted(unknown))}")

    buffers = gltf.get("buffers", []) or []
    if len(buffers) > 1:
        raise Rejected("more than one buffer (only the packed BIN chunk is allowed)")
    if buffers and int(buffers[0].get("byteLength", 0)) > len(bin_bytes):
        raise Rejected("buffer is larger than the BIN chunk")
    views = gltf.get("bufferViews", []) or []
    for i, v in enumerate(views):
        off, ln = int(v.get("byteOffset", 0)), int(v.get("byteLength", -1))
        if v.get("buffer", 0) != 0 or off < 0 or ln < 0 or off + ln > len(bin_bytes):
            raise Rejected(f"bufferViews[{i}] points outside the BIN chunk")
    images = gltf.get("images", []) or []
    for i, img in enumerate(images):
        mime, bv = img.get("mimeType"), img.get("bufferView")
        if mime not in IMAGE_MAGIC:
            raise Rejected(f"images[{i}] has type {mime!r}; only PNG, JPEG and WebP are allowed")
        if not isinstance(bv, int) or not 0 <= bv < len(views):
            raise Rejected(f"images[{i}] isn't packed in the file")
        off = int(views[bv].get("byteOffset", 0))
        if not IMAGE_MAGIC[mime](bin_bytes[off:off + int(views[bv]["byteLength"])]):
            raise Rejected(f"images[{i}] bytes don't match its type {mime}")
    meshes = len(gltf.get("meshes", []) or [])
    return f"{meshes} mesh{'es' if meshes != 1 else ''}, {len(images)} image{'s' if len(images) != 1 else ''}"


