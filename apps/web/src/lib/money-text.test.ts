import { describe, expect, it } from "vitest";
import { escapeMoney } from "./money-text";

describe("dollar amounts show as money, not math", () => {
  it("escapes prices", () => {
    expect(escapeMoney("**$0.003/M cache reads**, DeepInfra at **$0.048/$0.288**, and OpenRouter at **$0.15/M output**")).toBe(
      "**\\$0.003/M cache reads**, DeepInfra at **\\$0.048/\\$0.288**, and OpenRouter at **\\$0.15/M output**",
    );
    expect(escapeMoney("It costs $5. Or $1,200 a year, $3M raised, $20k.")).toBe("It costs \\$5. Or \\$1,200 a year, \\$3M raised, \\$20k.");
    expect(escapeMoney("$5")).toBe("\\$5");
  });
  it("leaves math and code alone", () => {
    expect(escapeMoney("The sum $2^n$ and $x+1$ and $$\\frac{1}{2}$$")).toBe("The sum $2^n$ and $x+1$ and $$\\frac{1}{2}$$");
    expect(escapeMoney("Run `echo $5` now")).toBe("Run `echo $5` now");
    expect(escapeMoney("```sh\nprice=$5\n```\nIt's $5.")).toBe("```sh\nprice=$5\n```\nIt's \\$5.");
    expect(escapeMoney("already \\$5 escaped")).toBe("already \\$5 escaped");
  });
});
