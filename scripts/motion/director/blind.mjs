// Local text review only. Keep the mapping out of the reviewer's packet.
import { randomInt } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assess } from "./assess.mjs";

const subjects = ["knife", "draw", "sentry", "signal", "beckon"];
const variants = ["home", "away", "new"];

export function blind(responses) {
  const report = assess(responses);
  if (report.issues) throw Error("Resolve assessment issues before making a comparison");
  const key = {};
  const groups = subjects.map((subject, index) => {
    const order = [...variants];
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    const rows = order.map((variant, i) => {
      const label = `${index + 1}${"ABC"[i]}`;
      const id = `${subject}-${variant}`;
      key[label] = id;
      const { effective } = report.rows.find((row) => row.id === id);
      return { label, text: effective };
    });
    return rows;
  });
  return { groups, key };
}

if (import.meta.main) {
  const folder = process.argv[2];
  if (!folder) throw Error("Choose a new private directory");
  const { groups, key } = blind(JSON.parse(readFileSync(0, "utf8")));
  mkdirSync(folder, { mode: 0o700 });
  for (const [name, data] of Object.entries({ groups, key }))
    writeFileSync(join(folder, `${name}.json`), JSON.stringify(data, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
}
