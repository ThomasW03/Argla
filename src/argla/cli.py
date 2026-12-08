"""Ligne de commande : `argla serve` et `argla demo`."""

from __future__ import annotations

import argparse
from pathlib import Path


def seed_demo(data: Path) -> str:
    """Un décor, deux personnages, un objet et une scène, sans clé API."""
    from . import imagegen
    from .store import Store

    store = Store(data)
    port = store.create_asset("decor", "Port de Vell", "A foggy fishing harbor at dawn, wooden docks, moored boats, distant hills")
    imagegen.generate_backdrop(port, store, provider="placeholder")
    elena = store.create_asset("personnage", "Elena", "Tall woman in her thirties, braided black hair, worn blue sea captain coat, leather boots")
    marek = store.create_asset("personnage", "Marek", "Thin young man, grey eyes, messy brown hair, patched wool sweater")
    boussole = store.create_asset("objet", "Boussole", "Antique brass compass with a red needle")
    for a, expr in ((elena, "grave"), (marek, "inquiet"), (boussole, "")):
        imagegen.generate_sprite(a, store, expression=expr, provider="placeholder")
    scene = store.create_scene(
        "Départ à l'aube",
        backdrop=port["id"],
        light={"preset": "aube"},
        entities=[
            {"key": "e1", "asset": elena["id"], "sprite": elena["sprites"][0]["path"], "x": -0.7, "z": 5.5, "height": 1.72, "flip": False},
            {"key": "e2", "asset": marek["id"], "sprite": marek["sprites"][0]["path"], "x": 0.9, "z": 6.5, "height": 1.65, "flip": True},
            {"key": "e3", "asset": boussole["id"], "sprite": boussole["sprites"][0]["path"], "x": 0.05, "z": 5.8, "height": 0.25, "lift": 1.0},
        ],
    )
    return scene["id"]


def main() -> None:
    parser = argparse.ArgumentParser(prog="argla")
    parser.add_argument("--data", default="data", help="dossier des assets et scènes (défaut : ./data)")
    sub = parser.add_subparsers(dest="cmd", required=True)
    serve = sub.add_parser("serve", help="lancer l'éditeur")
    serve.add_argument("--port", type=int, default=8765)
    sub.add_parser("demo", help="créer une scène d'exemple (sans clé API)")
    sub.add_parser("makehuman", help="télécharger et préparer le corps réaliste (MakeHuman, CC0 : corps, visage, vêtements, coiffures, peaux, yeux)")
    args = parser.parse_args()

    if args.cmd == "makehuman":
        from .makehuman import build, download, download_system

        root = Path(args.data) / "vendor" / "makehuman"
        download(root)
        download_system(root)
        print(f"Préparé : {build(root)}")
        return

    if args.cmd == "demo":
        print(f"Scène d'exemple créée : {seed_demo(Path(args.data))}")
    elif args.cmd == "serve":
        import uvicorn

        from .server import create_app

        print(f"Argla sur http://127.0.0.1:{args.port}  (données : {Path(args.data).resolve()})")
        uvicorn.run(create_app(args.data), host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
