import type { AuthoringWorldChange, Candidate, WorldReviewView, ViewProposal } from "./authoring";
import type { WorldId } from "./contracts";
import type { Construction } from "./world-construction";
import { WorldRejected } from "./world-document";
import type { WorldReadRevision, WorldSnapshot } from "./world-execution";

/** One detached candidate. Confirmation consumes exactly the issued review. */
export function openReview(
  base: WorldSnapshot,
  read: () => WorldSnapshot | undefined,
  admit: (candidate: Candidate) => ViewProposal | WorldRejected,
) {
  const review = reviewTicket(
    base.document.id,
    () => {
      if (read() !== base) return new WorldRejected({ world: base.document.id, reason: "stale" });
    },
    (proposal: ViewProposal) =>
      Object.freeze({ view: proposal.view, worlds: proposal.worlds }) as ReviewedConstruction,
  );
  return {
    ...review,
    preview: (stage: () => Candidate | WorldRejected | undefined) =>
      review.preview(() => {
        const candidate = stage();
        if (!candidate || candidate instanceof WorldRejected) return candidate;
        return admit(candidate);
      }),
  };
}

type Publication = Readonly<{
  publish: () => WorldRejected | undefined;
  discard: () => void;
}>;

function reviewTicket<Proposal extends Publication, Ticket>(
  world: WorldId | "",
  stale: () => WorldRejected | undefined,
  issue: (proposal: Proposal) => Ticket,
) {
  let active: { proposal: Proposal; review: Ticket } | undefined;
  let closed = false;
  let generation = 0;
  const reject = (reason: WorldRejected["reason"], detail?: string) =>
    new WorldRejected({ world, reason, detail });
  const clear = () => {
    generation++;
    active?.proposal.discard();
    active = undefined;
  };
  const available = () => {
    if (closed) return reject("proposal");
    return stale();
  };
  return {
    available,
    clear,
    preview(stage: () => Proposal | WorldRejected | undefined) {
      clear();
      const unavailable = available();
      if (unavailable) return unavailable;
      const pending = generation;
      const proposal = stage();
      if (!proposal || proposal instanceof WorldRejected) return proposal;
      const failed = available();
      if (generation !== pending || failed) {
        proposal.discard();
        return failed ?? reject("proposal", "Review was replaced during preparation.");
      }
      const review = issue(proposal);
      active = { proposal, review };
      return review;
    },
    confirm(review: Ticket | undefined) {
      const unavailable = available();
      const current = active;
      closed = true;
      if (unavailable || !current || current.review !== review) {
        clear();
        return unavailable ?? reject("proposal", "Review the current candidate.");
      }
      active = undefined;
      return current.proposal.publish();
    },
    cancel() {
      if (closed) return false;
      closed = true;
      clear();
      return true;
    },
  };
}

export function openWorldReview(
  world: WorldId | "",
  stale: () => WorldRejected | undefined,
  stage: (
    changes: readonly AuthoringWorldChange[],
    sources?: readonly WorldReadRevision[],
  ) => WorldReviewProposal | WorldRejected,
) {
  const review = reviewTicket(
    world,
    stale,
    (proposal: WorldReviewProposal) =>
      Object.freeze({ worlds: proposal.worlds, sources: proposal.sources }) as ReviewedWorlds,
  );
  return Object.freeze({
    ...review,
    preview: (changes: readonly AuthoringWorldChange[], sources?: readonly WorldReadRevision[]) =>
      review.preview(() => stage(changes, sources)),
  });
}

export type WorldReviewProposal = Publication &
  Readonly<{
    worlds: readonly WorldReviewView[];
    sources: readonly WorldReadRevision[];
  }>;

declare const reviewBrand: unique symbol;
/** A consumed review ticket. Fabricating one is a compile-time error. */
export type ReviewedConstruction = Readonly<{
  view: Construction;
  worlds: readonly WorldReviewView[];
  readonly [reviewBrand]: "Reviewed";
}>;
export type ReviewedWorlds = Readonly<{
  worlds: readonly WorldReviewView[];
  sources: readonly WorldReadRevision[];
  readonly [reviewBrand]: "ReviewedWorlds";
}>;
