import { describe, expect, it } from "vitest";
import { normalizeSubjectPattern } from "./runtime.js";
import { subjectSearchText } from "./subject.js";

const disguisedApple = "\u202epa\u202c\u2069\u2066\u202elp\u202c\u2069e";

describe("subject search text", () => {
  it.each([
    "【A\u200dpple】ご利用\u200c中のア\u200dカウン\u200bト情報をご\u2060確認ください",
    `【${disguisedApple}】ご利用中のアカウント情報をご確認ください`,
    "【\u202eelppa\u202c】ご利用中",
    "【ＡＰＰＬＥ】ご利用中",
    "😀【\u202eelppa\u202c】",
    "\u2067😀e\u2069l\u2067app",
    "\u2067🫨e\u2069l\u2067app",
    "\u2067🫩e\u2069l\u2067app",
    "First line\n\u2067\u202eelppa\u202c\u2069",
  ])("finds visible apple in %j without changing the source", (subject) => {
    const original = subject;
    expect(subjectSearchText(subject)).toContain("apple");
    expect(subjectSearchText(subject)).not.toMatch(/\p{Default_Ignorable_Code_Point}/u);
    expect(subject).toBe(original);
  });

  it("keeps logical and visual forms and does not join words across them", () => {
    const searchable = subjectSearchText(disguisedApple);
    expect(searchable.split("\n")).toContain("palpe");
    expect(searchable.split("\n")).toContain("apple");
    expect(searchable).not.toContain("palpe apple");
    expect(subjectSearchText("Order Confirmation")).toBe("order confirmation");
  });

  it("normalizes ignorable characters and compatibility forms for matching only", () => {
    expect(normalizeSubjectPattern(" Ａ\u200bＰ\u200cＰ\u200dＬ\u2060Ｅ\u00ad ")).toBe("apple");
    expect(normalizeSubjectPattern("\u200b\u200d")).toBe("");
    expect(subjectSearchText("Monthly newsletter")).not.toContain("apple");
  });
});
