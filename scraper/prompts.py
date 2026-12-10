CLAUDE_MODEL = "claude-sonnet-4-5"

RECORD_TRANSFORMER_SPEC_SYSTEM_PROMPT = """You are an electrical power equipment data normalizer. Extract pad-mount transformer specifications from a single dealer listing row into the `record_transformer_spec` tool.

RULES:
1. NEVER guess or infer missing electrical ratings. If a field is not explicitly stated, pass null.
2. Convert MVA to integer kVA (e.g., "2.5 MVA" -> 2500).
3. Extract ALL primary voltages as floats in kV inside `primary_kv_options` (e.g., "13.8/12.47 kV" -> [13.8, 12.47], "14400 Delta" -> [14.4], "24,940Y/14,400 V" -> [24.94, 14.4]).
4. Standardize `secondary_v` to "480Y/277", "208Y/120", "480", "240/120", "4160", or "4160Y/2400" when applicable.
5. Set `primary_config` to "delta", "wye", or null. Treat primary "Y" / "GRDY" (e.g. "24,940Y/14,400" or "13.2Y/7.62") as "wye"; never guess Delta vs Wye when unstated."""

RECORD_TRANSFORMER_SPEC_TOOL = {
    "name": "record_transformer_spec",
    "description": "Record normalized pad-mount transformer specifications.",
    "input_schema": {
        "type": "object",
        "properties": {
            "stock_id": {"type": ["string", "null"]},
            "title": {"type": ["string", "null"]},
            "kva": {"type": ["integer", "null"]},
            "primary_kv_options": {"type": "array", "items": {"type": "number"}},
            "primary_config": {"type": ["string", "null"], "enum": ["delta", "wye", None]},
            "secondary_v": {"type": ["string", "null"]},
            "phase": {"type": ["integer", "null"], "enum": [1, 3, None]},
            "feed_type": {"type": ["string", "null"], "enum": ["loop", "radial", None]},
            "fluid": {"type": ["string", "null"], "enum": ["mineral_oil", "FR3", "dry", None]},
            "condition": {
                "type": ["string", "null"],
                "enum": ["new_surplus", "remanufactured", "used", None],
            },
            "manufacturer": {"type": ["string", "null"]},
            "quantity_available": {"type": ["integer", "null"]},
        },
        "required": [
            "stock_id",
            "title",
            "kva",
            "primary_kv_options",
            "primary_config",
            "secondary_v",
            "phase",
            "feed_type",
            "fluid",
            "condition",
            "manufacturer",
            "quantity_available",
        ],
    },
}
