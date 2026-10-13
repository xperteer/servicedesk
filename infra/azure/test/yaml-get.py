"""Hilfsprogramm für dry-run.sh: liest einzelne Angaben aus der YAML-Definition einer Container App."""
import sys

import yaml

path, key = sys.argv[1], sys.argv[2]
with open(path, encoding="utf-8") as f:
    props = yaml.safe_load(f)["properties"]
config, container = props["configuration"], props["template"]["containers"][0]

if key == "env-names":
    print(" ".join(e["name"] for e in container["env"]))
elif key == "secret-names":
    print(" ".join(s["name"] for s in config["secrets"]))
elif key.startswith("envref."):
    print(next(e["secretRef"] for e in container["env"] if e["name"] == key[7:]))
elif key.startswith("env."):
    print(next(e["value"] for e in container["env"] if e["name"] == key[4:]))
elif key.startswith("secret."):
    print(next(s["value"] for s in config["secrets"] if s["name"] == key[7:]))
elif key == "ingress":
    print(config.get("ingress"))
elif key.startswith("ingress."):
    print(config["ingress"][key[8:]])
elif key in ("args", "command"):
    print(" ".join(container.get(key, [])))
elif key == "image":
    print(container["image"])
elif key == "registry":
    print(config["registries"][0]["server"])
elif key == "mount":
    print(container["volumeMounts"][0]["mountPath"])
else:
    sys.exit(f"Unbekannter Schlüssel: {key}")
