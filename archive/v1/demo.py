"""Données de démonstration (extraction factice), pour essayer l'interface sans clé API."""

FAKE = {
    "characters": [
        {"id": "elena", "name": "Elena", "aliases": ["la capitaine"], "appearance": "Grande, cheveux noirs tressés, manteau bleu usé.",
         "visual_prompt": "tall woman, braided black hair, worn blue coat", "traits": ["obstinée"],
         "relations": [{"target_id": "marek", "kind": "sœur de"}], "inferred": []},
        {"id": "marek", "name": "Marek", "aliases": [], "appearance": "Jeune homme maigre aux yeux gris.",
         "visual_prompt": "thin young man, grey eyes", "traits": [], "relations": [], "inferred": ["appearance"]},
    ],
    "places": [{"id": "port-de-vell", "name": "Port de Vell", "description": "Un port brumeux.", "visual_prompt": "foggy harbor, wooden docks", "inferred": []}],
    "objects": [{"id": "boussole", "name": "La boussole", "description": "Boussole en laiton.", "visual_prompt": "brass compass", "inferred": []}],
    "scenes": [{
        "id": "depart-a-l-aube", "title": "Départ à l'aube", "summary": "Elena tend la boussole à Marek sur le quai.",
        "place_id": "port-de-vell",
        "characters": [
            {"character_id": "elena", "action": "tend la boussole", "pose": "debout", "expression": "grave", "outfit": "", "position": "centre-gauche", "depth": "milieu", "facing": "droite"},
            {"character_id": "marek", "action": "hésite", "pose": "en retrait", "expression": "inquiet", "outfit": "", "position": "centre-droite", "depth": "milieu", "facing": "gauche"},
        ],
        "object_ids": ["boussole"], "mood": "mélancolique", "lighting": "lumière rasante", "time_of_day": "aube",
        "camera": "plan moyen", "visual_prompt": "woman hands a compass to a young man on a dock", "inferred": ["lighting"],
    }],
}
