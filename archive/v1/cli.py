"""Ligne de commande : `argla serve` et `argla extract fichier.txt`."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(prog="argla")
    parser.add_argument("--vault", default="vault", help="dossier du coffre (défaut : ./vault)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    serve = sub.add_parser("serve", help="lancer l'interface web")
    serve.add_argument("--port", type=int, default=8765)

    ex = sub.add_parser("extract", help="extraire un passage depuis un fichier texte")
    ex.add_argument("file")
    ex.add_argument("--book", default="")
    ex.add_argument("--chapter", default="")

    sub.add_parser("demo", help="remplir le coffre avec un exemple (sans clé API)")

    args = parser.parse_args()

    if args.cmd == "demo":
        from . import extract, imagegen
        from .demo import FAKE
        from .schema import Extraction
        from .vault import Vault

        vault = Vault(Path(args.vault))
        result = extract.merge(Extraction.model_validate(FAKE), vault, "Elena tendit la boussole à Marek sur le quai embrumé.", "Exemple", "1")
        for nid in ("elena", "marek", "port-de-vell", *result["scenes"]):
            imagegen.generate(vault.get(nid), vault, provider="placeholder")
        for nid, expr in (("elena", "grave"), ("marek", "inquiet"), ("boussole", "")):
            imagegen.generate_sprite(vault.get(nid), vault, expression=expr, provider="placeholder")
        print(f"Exemple créé dans {vault.root.resolve()}")
        return

    if args.cmd == "serve":
        import uvicorn

        from .server import create_app

        print(f"Argla sur http://127.0.0.1:{args.port}  (coffre : {Path(args.vault).resolve()})")
        uvicorn.run(create_app(args.vault), host="127.0.0.1", port=args.port)
    elif args.cmd == "extract":
        from dotenv import load_dotenv

        from .extract import merge, run_extraction
        from .vault import Vault

        load_dotenv()
        vault = Vault(Path(args.vault))
        text = Path(args.file).read_text("utf-8")
        result = merge(run_extraction(text, vault), vault, text, args.book, args.chapter)
        print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
