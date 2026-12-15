import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  planningCourseCardToneClass,
  planningCourseStatCardActiveClass,
  planningCourseStatCardIdleClass,
} from "./planning-course-card-tone";

describe("planning course card tones", () => {
  it("normalise les anciens slugs publics vers les couleurs du planning", () => {
    assert.equal(
      planningCourseCardToneClass("cours-de-yoga"),
      planningCourseCardToneClass("yoga"),
    );
    assert.equal(
      planningCourseStatCardIdleClass("cours-de-dance"),
      planningCourseStatCardIdleClass("dance"),
    );
    assert.equal(
      planningCourseStatCardActiveClass("cours-de-yoga"),
      planningCourseStatCardActiveClass("yoga"),
    );
  });

  it("conserve une tonalité neutre pour un cours inconnu", () => {
    assert.equal(
      planningCourseCardToneClass("cours-inconnu"),
      "border-brand-medium/25 bg-brand-light/40",
    );
  });
});
