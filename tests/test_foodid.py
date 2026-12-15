import json
from types import SimpleNamespace

from test_app import JPEG

from fatties.analysis import ClaudeAnalyzer, build_prompt, check_photo, make_analyzer
from fatties.foodid import FoodTable


def food(name, desc="", kcal=100, grams=300):
    return {"id": name, "name": name, "desc": desc, "basis": "Lab Analysis",
            "per100": {"kcal": kcal, "protein_g": 5, "carbs_g": 10, "fat_g": 3, "sugar_g": 1, "sodium_mg": 400},
            "servings": [{"label": "1 plate", "grams": grams}]}


TABLE = FoodTable([
    food("Chicken baked rice"), food("Roasted chicken rice", kcal=171, grams=361), food("Steamed chicken rice"),
    food("Kopi C siu dai", "Coffee with evaporated milk and less sugar"), food("Kopi"),
    food("Plain prata", "Layered pan-fried bread"), food("Prata bomb (cheese)", "Thicker roti prata with cheese"),
])


def test_lookup_finds_dishes_by_their_local_names():
    assert TABLE.search("roasted chicken rice")[0]["name"] == "Roasted chicken rice"
    assert [m["name"] for m in TABLE.search("chicken rice")][:3] == [
        "Chicken baked rice", "Roasted chicken rice", "Steamed chicken rice"]
    assert TABLE.search("kopi c siew dai")[0]["name"] == "Kopi C siu dai"  # siew and siu are one spelling
    assert "Plain prata" in [m["name"] for m in TABLE.search("roti prata")]
    assert TABLE.search("laksa") == []


def test_a_match_gives_per_100g_values_and_serving_weights():
    match = TABLE.search("roasted chicken rice")[0]
    assert match["per_100g"] == {"kcal": 171, "carbs_g": 10, "protein_g": 5, "fat_g": 3, "sugar_g": 1}
    assert match["servings"] == ["1 plate = 361 g"]
    answer = json.loads(TABLE.answer({"queries": ["kopi", "laksa"]}))
    assert answer["kopi"][0]["name"] == "Kopi" and answer["laksa"].startswith("no match")
    assert "error" in json.loads(TABLE.answer({"query": "kopi"}))


def test_without_the_data_file_estimates_go_on_without_lookups(tmp_path):
    assert FoodTable.load(tmp_path / "missing.json") is None
    analyzer = make_analyzer("claude", api_key="key", model="m", effort="medium", foodid_path=tmp_path / "missing.json")
    assert analyzer.foods is None
    assert "do not search" in build_prompt(meal_type=None, note=None, foodid=False)
    assert "lookup_sg_foodid" in build_prompt(meal_type=None, note=None, foodid=True)

    path = tmp_path / "sgfoodid.json"
    path.write_text(json.dumps({"foods": [food("Kopi")]}))
    assert len(make_analyzer("claude", api_key="key", model="m", effort="medium", foodid_path=path).foods) == 1


def test_claude_looks_up_hawker_dishes_and_gets_the_results_back():
    final = {"is_food": True, "meal_title": "Chicken rice", "description": "A plate of chicken rice.",
             "items": [{"name": "Roasted chicken rice", "local_name": "", "portion": "1 plate", "estimated_weight_g": 361,
                        "kcal": 617, "carbs_g": 36, "protein_g": 18, "fat_g": 11, "sugar_g": 4, "confidence": "medium",
                        "source": "SG FoodID: Roasted chicken rice"}],
             "assumptions": [], "overall_confidence": "medium"}
    lookup = SimpleNamespace(type="tool_use", id="tu_1", name="lookup_sg_foodid", input={"queries": ["chicken rice"]})
    replies = [
        SimpleNamespace(stop_reason="tool_use", content=[lookup], model="m",
                        usage=SimpleNamespace(input_tokens=100, output_tokens=10)),
        SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text=json.dumps(final))], model="m",
                        usage=SimpleNamespace(input_tokens=200, output_tokens=50)),
    ]
    calls = []

    def create(**kwargs):
        calls.append({**kwargs, "messages": list(kwargs["messages"])})
        return replies.pop(0)

    client = SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=create)))
    result = ClaudeAnalyzer("key", model="m", client=client, foods=TABLE).analyze(
        check_photo("image/jpeg", JPEG), meal_type="lunch", note=None)

    assert [tool["name"] for tool in calls[0]["tools"]] == ["web_search", "lookup_sg_foodid"]
    assert "lookup_sg_foodid" in calls[0]["messages"][0]["content"][1]["text"]
    sent = calls[1]["messages"]
    assert sent[1] == {"role": "assistant", "content": [lookup]}
    (tool_result,) = sent[2]["content"]
    assert tool_result["tool_use_id"] == "tu_1"
    assert json.loads(tool_result["content"])["chicken rice"][1]["name"] == "Roasted chicken rice"
    assert result["items"][0]["source"] == "SG FoodID: Roasted chicken rice"
    assert result["usage"] == {"input_tokens": 300, "output_tokens": 60, "web_searches": 0, "foodid_lookups": 1}


def test_an_unknown_tool_call_gets_an_error_result():
    block = SimpleNamespace(type="tool_use", id="tu_2", name="something_else", input={})
    (result,) = ClaudeAnalyzer("key", model="m", foods=TABLE)._lookup([block])
    assert result["is_error"] and result["tool_use_id"] == "tu_2"
