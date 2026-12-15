"""Look up Singapore dishes in SG FoodID, the Health Promotion Board's food database.

The data file is not in the repository. It is a JSON object whose ``foods`` list
holds entries like::

    {"id": "F05100022", "name": "Claypot chicken rice", "desc": "...",
     "per100": {"kcal": 175, "protein_g": 12.4, "carbs_g": 17.8, "fat_g": 5.3, "sugar_g": 0.2},
     "servings": [{"label": "1 bowl", "grams": 532}], "basis": "Lab Analysis"}

Nutrients are per 100 g of edible food and serving grams are edible weight.
Claude calls the lookup as a tool and scales the numbers to what it sees.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

MAX_QUERIES = 12
MATCHES_PER_QUERY = 8
_NUTRIENTS = ("kcal", "carbs_g", "protein_g", "fat_g", "sugar_g")

TOOL = {
    "name": "lookup_sg_foodid",
    "description": (
        "Search SG FoodID, the Health Promotion Board's database of foods eaten in Singapore, including hawker "
        "dishes, kopitiam drinks and home-style food. Give one short query per dish or drink, all in one call, "
        "using common names (e.g. 'chicken rice', 'kopi c', 'char kway teow', 'fried egg'). Returns up to "
        f"{MATCHES_PER_QUERY} entries per query with nutrients per 100 g of edible food and typical serving weights."
    ),
    "input_schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["queries"],
        "properties": {
            "queries": {
                "type": "array",
                "items": {"type": "string"},
                "description": f"Food names to look up, at most {MAX_QUERIES}.",
            }
        },
    },
}


_SPELLINGS = {"siew": "siu", "fried": "fry"}  # local spellings vary


def _words(text: str) -> list[str]:
    # A trailing s is dropped so 'noodles' finds 'noodle'; 'kopi-c' and 'kopi c' read alike.
    words = [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in re.findall(r"[a-z0-9]+", text.lower())]
    return [_SPELLINGS.get(w, w) for w in words]


@dataclass(frozen=True)
class _Food:
    entry: dict[str, Any]
    name_words: frozenset[str]
    desc_words: frozenset[str]


class FoodTable:
    def __init__(self, foods: list[dict[str, Any]]):
        self._foods = [
            _Food(food, frozenset(_words(food["name"])), frozenset(_words(food.get("desc") or "")))
            for food in foods
            if isinstance(food, dict) and food.get("name") and isinstance(food.get("per100"), dict)
        ]

    def __len__(self) -> int:
        return len(self._foods)

    @classmethod
    def load(cls, path: Path) -> FoodTable | None:
        """The table, or None when the file is missing, so estimates go on without it."""
        if not path.is_file():
            return None
        data = json.loads(path.read_text())
        return cls(data["foods"] if isinstance(data, dict) else data)

    def search(self, query: str, limit: int = MATCHES_PER_QUERY) -> list[dict[str, Any]]:
        words = list(dict.fromkeys(_words(query)))
        if not words:
            return []
        query_name = " ".join(words)
        ranked = []
        for food in self._foods:
            in_name = sum(w in food.name_words for w in words)
            matched = sum(w in food.name_words or w in food.desc_words for w in words)
            # One word may miss ('roti prata' finds 'Plain prata'); full matches still rank first.
            if in_name == 0 or matched < len(words) - (len(words) >= 2):
                continue
            exact = " ".join(_words(food.entry["name"])) == query_name
            ranked.append((-exact, -matched, -in_name, len(food.name_words), food.entry["name"], food))
        ranked.sort(key=lambda row: row[:5])
        return [_describe(row[-1].entry) for row in ranked[:limit]]

    def answer(self, tool_input: Any) -> str:
        """The tool result for one call: matches per query, as compact JSON."""
        queries = tool_input.get("queries") if isinstance(tool_input, dict) else None
        if not isinstance(queries, list) or not queries:
            return json.dumps({"error": "queries must be a list of food names"})
        return json.dumps(
            {str(q)[:100]: self.search(str(q)) or "no match: estimate this one" for q in queries[:MAX_QUERIES]},
            ensure_ascii=False,
        )


def _describe(food: dict[str, Any]) -> dict[str, Any]:
    per100 = food["per100"]
    return {
        "name": food["name"],
        "desc": food.get("desc") or "",
        "per_100g": {key: per100.get(key) for key in _NUTRIENTS},
        "servings": [f"{s['label']} = {s['grams']} g" for s in food.get("servings") or [] if "grams" in s],
    }
