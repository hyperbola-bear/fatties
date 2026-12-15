import json
from types import SimpleNamespace

from test_app import JPEG

from fatties.analysis import ClaudeAnalyzer, build_prompt, check_photo, validate_analysis


def test_branded_food_uses_published_nutrition_and_hawker_food_is_estimated():
    prompt = build_prompt(meal_type="snack", note=None)
    assert "nutrition label readable in the photo" in prompt and "search the web" in prompt
    assert "do not search" in prompt


def test_the_source_of_published_numbers_survives_validation():
    item = {"name": "Milo", "local_name": "", "portion": "1 sachet", "estimated_weight_g": 33, "kcal": 145,
            "carbs_g": 23, "protein_g": 2, "fat_g": 5, "sugar_g": 15, "confidence": "high",
            "source": "nutrition label in the photo"}
    assert validate_analysis({"is_food": True, "items": [item]})["items"][0]["source"] == "nutrition label in the photo"
    assert validate_analysis({"is_food": True, "items": [{**item, "source": None}]})["items"][0]["source"] == ""


def test_a_paused_search_turn_is_resumed():
    final = {"is_food": False, "meal_title": "", "description": "a wall", "items": [],
             "assumptions": [], "overall_confidence": "low"}

    def reply(stop, text, searches):
        return SimpleNamespace(stop_reason=stop, content=[SimpleNamespace(type="text", text=text)], model="m",
                               container=SimpleNamespace(id="ctr_1"),
                               usage=SimpleNamespace(input_tokens=1, output_tokens=1,
                                                     server_tool_use=SimpleNamespace(web_search_requests=searches)))

    calls, replies = [], [reply("pause_turn", "Searching", 2), reply("end_turn", json.dumps(final), 1)]

    def create(**kwargs):
        calls.append({**kwargs, "messages": list(kwargs["messages"])})
        return replies.pop(0)

    client = SimpleNamespace(beta=SimpleNamespace(messages=SimpleNamespace(create=create)))
    result = ClaudeAnalyzer("key", model="m", client=client).analyze(check_photo("image/jpeg", JPEG), meal_type=None, note=None)
    assert result["usage"]["web_searches"] == 3 and result["description"] == "a wall"
    assert len(calls) == 2 and calls[1]["messages"][-1]["role"] == "assistant"
    assert calls[1]["extra_body"]["container"] == "ctr_1"
