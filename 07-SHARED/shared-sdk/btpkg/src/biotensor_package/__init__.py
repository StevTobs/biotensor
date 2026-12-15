"""BIOTENSOR Model Package (.btpkg), shared by Vision Forge (writes) and Vision Runtime (opens).

A package is a zip with ``manifest.json`` (07-SHARED/api-contracts/model-package.schema.json) and the files it
lists. Opening one checks, before anything is used: zip structure and paths (zip-slip, links, unlisted files,
zip bombs), the manifest against the schema, the format version, size + SHA-256 of every listed file and, when
present, the Ed25519 signature (BT-05.01.17). Nothing here touches the network.
"""

from biotensor_package.archive import OpenedPackage, file_entry, open_package, write_package
from biotensor_package.errors import PackageError, PackageErrorCode
from biotensor_package.manifest import FORMAT, FORMAT_VERSION, canonical_bytes, validate_manifest
from biotensor_package.signing import generate_private_key, key_id, load_private_key, public_key_b64, save_private_key, sign

__all__ = [
    "FORMAT",
    "FORMAT_VERSION",
    "OpenedPackage",
    "PackageError",
    "PackageErrorCode",
    "canonical_bytes",
    "file_entry",
    "generate_private_key",
    "key_id",
    "load_private_key",
    "open_package",
    "public_key_b64",
    "save_private_key",
    "sign",
    "validate_manifest",
    "write_package",
]
