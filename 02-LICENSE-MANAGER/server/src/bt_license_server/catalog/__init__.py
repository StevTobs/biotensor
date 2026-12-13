"""Product / edition / feature entitlement catalog (BT-03.01.13).

The catalog is a versioned JSON file reviewed in Git, so a change to what an edition includes is
visible in code review and cannot be made from the admin dashboard (it is a Feature Matrix change).
Per-licence *custom* entitlements (Enterprise agreements) are stored on the licence and validated here.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from importlib import resources
from typing import Any

KEY_PATTERN = re.compile(r"^(forge|runtime)\.[a-z0-9_]+\.[a-z0-9_]+$")
UNLIMITED = -1

EntitlementValue = bool | int


class CatalogError(ValueError):
    """Catalog file or a custom entitlement is invalid."""


@dataclass(frozen=True)
class Feature:
    key: str
    type: str  # "bool" | "int"
    values: dict[str, EntitlementValue]
    requires: tuple[str, ...] = ()
    requires_any: tuple[str, ...] = ()
    minimum: int = 0
    unlimited: int | None = None

    @property
    def product_prefix(self) -> str:
        return self.key.split(".", 1)[0]

    def check_value(self, value: Any) -> EntitlementValue:
        if self.type == "bool":
            if not isinstance(value, bool):
                raise CatalogError(f"{self.key} must be true or false")
            return value
        if isinstance(value, bool) or not isinstance(value, int):
            raise CatalogError(f"{self.key} must be an integer")
        if value != self.unlimited and value < self.minimum:
            raise CatalogError(f"{self.key} must be >= {self.minimum} or {self.unlimited} (unlimited)")
        return value


def _enabled(value: EntitlementValue) -> bool:
    return value is True or (not isinstance(value, bool) and value != 0)


@dataclass(frozen=True)
class Catalog:
    version: int
    products: dict[str, Any]
    features: dict[str, Feature]

    def editions(self, product: str) -> dict[str, Any]:
        return self.products[product]["editions"]

    def edition_product(self, edition: str) -> str | None:
        for product, info in self.products.items():
            if edition in info["editions"]:
                return product
        return None

    def allowed_terms(self, product: str, edition: str) -> list[str]:
        return list(self.editions(product)[edition]["terms"])

    def trial_days(self) -> int:
        return int(self.editions("vision-forge")["lite"]["trial_days"])

    def entitlements_for(self, edition: str, custom: dict[str, Any] | None = None) -> dict[str, EntitlementValue]:
        """Edition defaults merged with validated custom overrides, then dependency-checked."""
        product = self.edition_product(edition)
        if product is None and edition != "runtime-free":
            raise CatalogError(f"unknown edition {edition}")
        prefix = "forge" if product == "vision-forge" else "runtime"
        result = {k: f.values[edition] for k, f in self.features.items() if f.product_prefix == prefix and edition in f.values}
        for key, value in (custom or {}).items():
            feature = self.features.get(key)
            if feature is None:
                raise CatalogError(f"unknown feature {key}")
            if feature.product_prefix != prefix:
                raise CatalogError(f"{key} does not belong to {product}")
            result[key] = feature.check_value(value)
        self.check_dependencies(result)
        return result

    def check_dependencies(self, ents: dict[str, EntitlementValue]) -> None:
        for key, value in ents.items():
            if not _enabled(value):
                continue
            f = self.features[key]
            missing = [r for r in f.requires if not _enabled(ents.get(r, False))]
            if missing:
                raise CatalogError(f"{key} requires {', '.join(missing)}")
            if f.requires_any and not any(_enabled(ents.get(r, False)) for r in f.requires_any):
                raise CatalogError(f"{key} requires one of {', '.join(f.requires_any)}")


def parse_catalog(data: dict[str, Any]) -> Catalog:
    features: dict[str, Feature] = {}
    editions = {e for p in data["products"].values() for e in p["editions"]} | {"runtime-free"}
    for key, raw in data["features"].items():
        if not KEY_PATTERN.match(key):
            raise CatalogError(f"bad feature key {key}")
        if raw["type"] not in ("bool", "int"):
            raise CatalogError(f"{key}: bad type")
        unknown = set(raw["values"]) - editions
        if unknown:
            raise CatalogError(f"{key}: unknown editions {unknown}")
        feature = Feature(
            key=key,
            type=raw["type"],
            values=raw["values"],
            requires=tuple(raw.get("requires", ())),
            requires_any=tuple(raw.get("requires_any", ())),
            minimum=raw.get("min", 0),
            unlimited=raw.get("unlimited"),
        )
        for v in feature.values.values():
            feature.check_value(v)
        features[key] = feature
    for f in features.values():
        for dep in (*f.requires, *f.requires_any):
            if dep not in features:
                raise CatalogError(f"{f.key} depends on unknown {dep}")
    catalog = Catalog(version=int(data["catalog_version"]), products=data["products"], features=features)
    for edition in editions:  # every edition default set must satisfy its own dependencies
        catalog.entitlements_for(edition)
    return catalog


@lru_cache(maxsize=1)
def load_catalog() -> Catalog:
    text = resources.files(__package__).joinpath("entitlements.v1.json").read_text(encoding="utf-8")
    return parse_catalog(json.loads(text))
