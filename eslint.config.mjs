import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/** @type {import("eslint").Linter.Config[]} */
const config = [
  { ignores: [".next/**", "node_modules/**", "src/generated/**", "storage/**", "test-results/**", "playwright-report/**", "next-env.d.ts"] },
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": ["warn", { prefer: "type-imports", fixStyle: "inline-type-imports" }],
    },
  },
  {
    // Modulgrenzen: Oberfläche und Client-Code greifen nie direkt auf Datenbank oder Services zu (nur über die REST-API).
    files: ["src/components/**", "src/lib/client/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@/lib/db", "@/lib/env", "@/lib/logger", "@/worker/*"], message: "Client-Code darf keine Server-Module importieren." },
            { group: ["@/modules/*/service", "@/modules/*/views", "@/modules/*/storage", "@/generated/prisma/client"], allowTypeImports: true, message: "Aus Service-Modulen dürfen im Client nur Typen importiert werden." },
          ],
        },
      ],
    },
  },
];

export default config;
