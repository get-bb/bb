import { describe, expect, it } from "vitest";
import {
  OPENCODE_ACP_DIALECT,
  GENERIC_ACP_DIALECT,
  OMP_ACP_DIALECT,
} from "./dialect.js";
import { planAcpElicitation } from "./elicitation.js";

function planGeneric(params: unknown) {
  return planAcpElicitation(params, GENERIC_ACP_DIALECT);
}

function planOmp(params: unknown) {
  return planAcpElicitation(params, OMP_ACP_DIALECT);
}

function form(
  properties: Record<string, unknown>,
  message = "Pick a plan",
  required: string[] = Object.keys(properties),
) {
  return {
    sessionId: "s1",
    mode: "form",
    message,
    requestedSchema: { type: "object", properties, required },
  };
}

function ompQuestions(count: number) {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      [
        `q${index}`,
        {
          type: "string",
          title: `Question ${index}`,
          oneOf: [
            { const: "a", title: "A" },
            { const: "b", title: "B" },
          ],
        },
      ],
      [`q${index}__other`, { type: "string", title: "Other (type your own)" }],
    ]).flat(),
  );
}

function droidQuestion(index: number) {
  return {
    [`question_${index}`]: {
      type: "string",
      title: `Topic ${index}`,
      description: `Which color ${index}?`,
      oneOf: [
        { const: "option_0", title: "Red" },
        { const: "option_1", title: "Blue" },
        { const: "other", title: "Other answer" },
      ],
    },
    [`question_${index}_other`]: {
      type: "string",
      title: `Topic ${index}: Other answer`,
      description: "Enter your answer here if you select Other answer.",
    },
  };
}

function questions(plan: ReturnType<typeof planAcpElicitation>) {
  if (plan.kind !== "questions") {
    throw new Error(`expected questions, got ${JSON.stringify(plan)}`);
  }
  return plan;
}

describe("planAcpElicitation", () => {
  it("turns each field kind into a question and decodes the answers back to typed content", () => {
    const plan = questions(
      planGeneric(
        form({
          strategy: {
            type: "string",
            title: "Strategy",
            description: "How far to go",
            enum: ["conservative", "balanced", "aggressive"],
          },
          targets: {
            type: "array",
            items: {
              anyOf: [
                { const: "web", title: "Web app" },
                { const: "cli", title: "CLI" },
              ],
            },
          },
          dryRun: { type: "boolean" },
          retries: { type: "integer", title: "Retries" },
        }),
      ),
    );

    expect(plan.payload.questions).toEqual([
      {
        id: "strategy",
        prompt: "Pick a plan\n\nStrategy\nHow far to go",
        shortLabel: "Strategy",
        multiSelect: false,
        options: [
          { value: "conservative", label: "conservative" },
          { value: "balanced", label: "balanced" },
          { value: "aggressive", label: "aggressive" },
        ],
        allowFreeText: false,
        required: true,
      },
      {
        id: "targets",
        prompt: "targets",
        shortLabel: "targets",
        multiSelect: true,
        options: [
          { value: "web", label: "Web app" },
          { value: "cli", label: "CLI" },
        ],
        allowFreeText: false,
        required: true,
      },
      {
        id: "dryRun",
        prompt: "dryRun",
        shortLabel: "dryRun",
        multiSelect: false,
        options: [
          { value: "true", label: "Yes" },
          { value: "false", label: "No" },
        ],
        allowFreeText: false,
        required: true,
      },
      {
        id: "retries",
        prompt: "Retries\nEnter a whole number.",
        shortLabel: "Retries",
        multiSelect: false,
        allowFreeText: true,
        required: true,
      },
    ]);

    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: {
          strategy: { selected: ["balanced"] },
          targets: { selected: ["web", "cli"] },
          dryRun: { selected: ["false"] },
          retries: { selected: [], freeText: " 3 " },
        },
      }),
    ).toEqual({
      action: "accept",
      content: {
        strategy: "balanced",
        targets: ["web", "cli"],
        dryRun: false,
        retries: 3,
      },
    });
  });

  it("reports an answer that does not fit its field instead of declining for the user", () => {
    const plan = questions(planGeneric(form({ retries: { type: "integer" } })));
    const unmappable = {
      unmappable: 'the answer to "retries" does not fit that field',
    };
    for (const freeText of ["many", "2.5"]) {
      expect(
        plan.toResponse({
          kind: "user_answer",
          answers: { retries: { selected: [], freeText } },
        }),
      ).toEqual(unmappable);
    }
    expect(plan.toResponse({ kind: "user_answer", answers: {} })).toEqual(
      unmappable,
    );
  });

  it("asks for a typed answer when a choice has more options than the card can list, and matches it by value or label", () => {
    const plan = questions(
      planGeneric(
        form({
          branch: {
            type: "string",
            oneOf: ["main", "dev", "release", "hotfix", "next"].map(
              (value) => ({ const: value, title: value.toUpperCase() }),
            ),
          },
        }),
      ),
    );
    expect(plan.payload.questions[0]).toMatchObject({
      allowFreeText: true,
      prompt: "Pick a plan\n\nbranch\nOne of: MAIN, DEV, RELEASE, HOTFIX, NEXT",
    });
    expect(plan.payload.questions[0]?.options).toBeUndefined();
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { branch: { selected: [], freeText: "Hotfix" } },
      }),
    ).toEqual({ action: "accept", content: { branch: "hotfix" } });
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { branch: { selected: [], freeText: "staging" } },
      }),
    ).toEqual({ unmappable: 'the answer to "branch" does not fit that field' });
  });

  it("shows a form without fields as accept or decline", () => {
    const plan = questions(planGeneric(form({}, "Deploy now?")));
    expect(plan.payload.questions).toMatchObject([
      {
        prompt: "Deploy now?",
        options: [{ label: "Accept" }, { label: "Decline" }],
      },
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { confirm: { selected: ["accept"] } },
      }),
    ).toEqual({ action: "accept", content: {} });
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { confirm: { selected: ["decline"] } },
      }),
    ).toEqual({ action: "decline" });
    expect(plan.toResponse({ kind: "user_answer", answers: {} })).toEqual({
      unmappable: "the answer was neither Accept nor Decline",
    });
  });

  describe("OpenCode custom answers", () => {
    const q0 = {
      type: "string",
      title: "Palette",
      description: "Choose a color.",
      oneOf: [
        { const: "Slate", title: "Slate", description: "Cool gray" },
        { const: "Lime", title: "Lime", description: "Bright green" },
        { const: "Rose", title: "Rose", description: "Warm pink" },
      ],
    };
    const q0_custom = {
      type: "string",
      title: "Palette (other)",
      description: "Type your own answer",
    };

    it("asks once and returns the label or the custom key, not both", () => {
      const params = form({ q0, q0_custom }, "Questions", []);
      const plan = questions(planAcpElicitation(params, OPENCODE_ACP_DIALECT));
      expect(plan.payload.questions).toEqual([
        {
          id: "q0",
          prompt: "Questions\n\nPalette\nChoose a color.",
          shortLabel: "Palette",
          multiSelect: false,
          options: q0.oneOf.map(({ const: value, title, description }) => ({
            value,
            label: title,
            description,
          })),
          allowFreeText: true,
          required: false,
        },
      ]);
      expect(
        plan.toResponse({
          kind: "user_answer",
          answers: { q0: { selected: ["Lime"] } },
        }),
      ).toEqual({ action: "accept", content: { q0: "Lime" } });
      expect(
        plan.toResponse({
          kind: "user_answer",
          answers: { q0: { selected: [], freeText: "Gold" } },
        }),
      ).toEqual({ action: "accept", content: { q0_custom: "Gold" } });
      expect(plan.toResponse({ kind: "user_answer", answers: {} })).toEqual({
        action: "accept",
        content: {},
      });
      expect(questions(planGeneric(params)).payload.questions).toHaveLength(2);
    });

    it("keeps an actual option named other selectable", () => {
      const pick = {
        ...q0,
        oneOf: [...q0.oneOf, { const: "other", title: "other" }],
      };
      const plan = questions(
        planAcpElicitation(
          form({ q0: pick, q0_custom }, "Questions", []),
          OPENCODE_ACP_DIALECT,
        ),
      );
      expect(plan.payload.questions[0]?.options).toHaveLength(4);
      expect(
        plan.toResponse({
          kind: "user_answer",
          answers: { q0: { selected: ["other"] } },
        }),
      ).toEqual({ action: "accept", content: { q0: "other" } });
    });

    it("keeps required, constrained, unrelated and over-limit fields separate", () => {
      const large = {
        ...q0,
        oneOf: [...q0.oneOf, { const: "Tan" }, { const: "Gold" }],
      };
      for (const params of [
        form({ q0, q0_custom }, "Questions", ["q0"]),
        form({ q0, q0_custom }, "Questions", ["q0_custom"]),
        form(
          { q0, q0_custom: { ...q0_custom, minLength: 5 } },
          "Questions",
          [],
        ),
        form(
          { q0, q0_custom: { type: "string", title: "Notes" } },
          "Questions",
          [],
        ),
        form({ q0: large, q0_custom }, "Questions", []),
      ]) {
        expect(
          questions(
            planAcpElicitation(params, OPENCODE_ACP_DIALECT),
          ).payload.questions.map((q) => q.id),
        ).toEqual(["q0", "q0_custom"]);
      }
    });
  });

  it("folds an omp choice and its optional __other text field into one question (#6031)", () => {
    const plan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "Answer 1 question",
        requestedSchema: { type: "object", properties: ompQuestions(1) },
      }),
    );
    expect(plan.payload.questions).toEqual([
      {
        id: "q0",
        prompt: "Answer 1 question\n\nQuestion 0",
        shortLabel: "Question 0",
        multiSelect: false,
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
        allowFreeText: true,
        required: false,
      },
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q0: { selected: [], freeText: " gamma " } },
      }),
    ).toEqual({ action: "accept", content: { q0__other: "gamma" } });
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q0: { selected: ["b"] } },
      }),
    ).toEqual({ action: "accept", content: { q0: "b" } });
    expect(plan.toResponse({ kind: "user_answer", answers: {} })).toEqual({
      action: "accept",
      content: {},
    });
  });

  it("shows omp's lone question once when it is both the message and the field title", () => {
    const plan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "What goes into this change?",
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "array",
              title: "What goes into this change?",
              description: "Search fixes",
              items: {
                anyOf: [
                  { const: "Quick fixes", title: "Quick fixes" },
                  { const: "Big indexes", title: "Big indexes" },
                ],
              },
            },
            q0__other: { type: "string", title: "Other (type your own)" },
          },
        },
      }),
    );
    expect(plan.payload.questions[0]?.prompt).toBe(
      "What goes into this change?\nSearch fixes",
    );
  });

  it("heads omp's question with its field description and keeps each option's description (#7111)", () => {
    const question = "Which color theme should this demo use?";
    const plan = questions(
      planOmp({
        sessionId: "s1",
        mode: "form",
        message: question,
        requestedSchema: {
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: question,
              description: "Theme",
              oneOf: [
                {
                  const: "Light",
                  title: "Light",
                  description: "Use a light background and dark text.",
                },
                { const: "Dark", title: "Dark", description: "  " },
              ],
            },
            q0__other: { type: "string", title: "Other (type your own)" },
          },
        },
      }),
    );
    expect(plan.payload.questions).toEqual([
      {
        id: "q0",
        prompt: question,
        shortLabel: "Theme",
        multiSelect: false,
        options: [
          {
            value: "Light",
            label: "Light",
            description: "Use a light background and dark text.",
          },
          { value: "Dark", label: "Dark" },
        ],
        allowFreeText: true,
        required: false,
      },
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q0: { selected: [], freeText: "Sepia" } },
      }),
    ).toEqual({ action: "accept", content: { q0__other: "Sepia" } });
  });

  it("folds a multi-select and its __other field, returning both the picks and the typed text", () => {
    const plan = questions(
      planGeneric(
        form(
          {
            q0: {
              type: "array",
              items: { enum: ["web", "cli"] },
            },
            q0__other: { type: "string" },
          },
          "Pick a plan",
          [],
        ),
      ),
    );
    expect(plan.payload.questions).toMatchObject([
      { id: "q0", multiSelect: true, allowFreeText: true, required: false },
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { q0: { selected: ["web"], freeText: "desktop" } },
      }),
    ).toEqual({
      action: "accept",
      content: { q0: ["web"], q0__other: "desktop" },
    });
  });

  it("folds a Droid choice and its _other field, hiding the other option and keeping the choice required (#6131)", () => {
    const plan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "Droid needs your answers to continue.",
        requestedSchema: {
          type: "object",
          required: ["question_1"],
          properties: droidQuestion(1),
        },
      }),
    );
    expect(plan.payload.questions).toEqual([
      {
        id: "question_1",
        prompt:
          "Droid needs your answers to continue.\n\nTopic 1\nWhich color 1?",
        shortLabel: "Topic 1",
        multiSelect: false,
        options: [
          { value: "option_0", label: "Red" },
          { value: "option_1", label: "Blue" },
        ],
        allowFreeText: true,
        required: true,
      },
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { question_1: { selected: ["option_1"] } },
      }),
    ).toEqual({ action: "accept", content: { question_1: "option_1" } });
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { question_1: { selected: [], freeText: "Green" } },
      }),
    ).toEqual({
      action: "accept",
      content: { question_1: "other", question_1_other: "Green" },
    });
  });

  it("shows a four-question Droid form as four questions (#6131)", () => {
    const plan = questions(
      planGeneric({
        sessionId: "s1",
        mode: "form",
        message: "Droid needs your answers to continue.",
        requestedSchema: {
          type: "object",
          required: ["question_1", "question_2", "question_3", "question_4"],
          properties: {
            ...droidQuestion(1),
            ...droidQuestion(2),
            ...droidQuestion(3),
            ...droidQuestion(4),
          },
        },
      }),
    );
    expect(plan.payload.questions.map((question) => question.id)).toEqual([
      "question_1",
      "question_2",
      "question_3",
      "question_4",
    ]);
  });

  it("lists every option when hiding the other value brings a choice within the card's limit", () => {
    const plan = questions(
      planGeneric(
        form(
          {
            pick: {
              type: "string",
              enum: ["a", "b", "c", "d", "other"],
            },
            pick_other: { type: "string" },
          },
          "Pick a plan",
          ["pick"],
        ),
      ),
    );
    expect(plan.payload.questions).toMatchObject([
      {
        id: "pick",
        options: [
          { value: "a" },
          { value: "b" },
          { value: "c" },
          { value: "d" },
        ],
        allowFreeText: true,
      },
    ]);
  });

  it.each([
    {
      reason: "the choice is required and has no other value",
      choice: { type: "string", enum: ["a", "b"] },
      companion: { type: "string" },
      required: ["choice"],
    },
    {
      reason: "the companion is required",
      choice: { type: "string", enum: ["a", "other"] },
      companion: { type: "string" },
      required: ["choice", "choice_other"],
    },
    {
      reason: "the companion has a format",
      choice: { type: "string", enum: ["a", "other"] },
      companion: { type: "string", format: "email" },
      required: ["choice"],
    },
    {
      reason: "the companion is not plain text",
      choice: { type: "string", enum: ["a", "other"] },
      companion: { type: "integer" },
      required: ["choice"],
    },
  ])(
    "keeps the companion separate when $reason",
    ({ choice, companion, required }) => {
      const plan = questions(
        planGeneric(
          form({ choice, choice_other: companion }, "Pick a plan", required),
        ),
      );
      expect(plan.payload.questions.map((question) => question.id)).toEqual([
        "choice",
        "choice_other",
      ]);
    },
  );

  it("does not treat an option labelled Other as the other value", () => {
    const plan = questions(
      planGeneric(
        form(
          {
            choice: {
              type: "string",
              oneOf: [
                { const: "a", title: "A" },
                { const: "other-team", title: "Other team" },
              ],
            },
            choice_other: { type: "string" },
          },
          "Pick a plan",
          [],
        ),
      ),
    );
    expect(plan.payload.questions).toMatchObject([
      {
        id: "choice",
        options: [
          { value: "a", label: "A" },
          { value: "other-team", label: "Other team" },
        ],
        allowFreeText: true,
      },
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { choice: { selected: [], freeText: "Platform" } },
      }),
    ).toEqual({ action: "accept", content: { choice_other: "Platform" } });
  });

  it("lets fields missing from requestedSchema.required be left blank and leaves them out of the content (#6131)", () => {
    const plan = questions(
      planGeneric(
        form(
          {
            strategy: { type: "string", enum: ["fast", "safe"] },
            notes: { type: "string", title: "Notes" },
            retries: { type: "integer" },
          },
          "Pick a plan",
          ["strategy"],
        ),
      ),
    );
    expect(
      plan.payload.questions.map((question) => [
        question.id,
        question.required,
      ]),
    ).toEqual([
      ["strategy", true],
      ["notes", false],
      ["retries", false],
    ]);
    expect(
      plan.toResponse({
        kind: "user_answer",
        answers: { strategy: { selected: ["safe"] }, notes: { selected: [] } },
      }),
    ).toEqual({ action: "accept", content: { strategy: "safe" } });
  });

  it("counts questions after folding against the limit (#6266, #6508)", () => {
    expect(
      questions(planGeneric(form(ompQuestions(10), "Pick", []))).payload
        .questions,
    ).toHaveLength(10);
    expect(planGeneric(form(ompQuestions(11), "Pick", []))).toEqual({
      kind: "unsupported",
      reason: "bb shows at most 10 questions and this form has 11",
    });
  });

  it("refuses forms it cannot show, with the reason", () => {
    expect(planGeneric({ mode: "url", url: "https://example.com" })).toEqual({
      kind: "unsupported",
      reason: 'bb does not offer the "url" elicitation mode',
    });
    expect(
      planGeneric(
        form(
          Object.fromEntries(
            Array.from({ length: 11 }, (_, index) => [
              `field${index}`,
              { type: "string" },
            ]),
          ),
        ),
      ),
    ).toEqual({
      kind: "unsupported",
      reason: "bb shows at most 10 questions and this form has 11",
    });
    expect(planGeneric(form({ nested: { type: "object" } }))).toEqual({
      kind: "unsupported",
      reason: 'bb cannot show the field "nested"',
    });
  });
});
