import type { Container } from "pixi.js";
import {
  Constraints,
  type AnchorOf,
  type ArrangementOf,
  type AxisOf,
  type DistributionOf,
  type EdgeOf,
} from "./constraints";

export { AttachmentRejected, within } from "./constraints";
export type { DerivedPose, DistributionSpacing, DriverEdit, SpatialPreview } from "./constraints";
export type Anchor = AnchorOf<Container>;
export type Arrangement = ArrangementOf<Container>;
export type AlignmentAxis = AxisOf<Container>;
export type Distribution = DistributionOf<Container>;
export type EdgeDescription = EdgeOf<Container>;

/** Compatibility adapter for native-authored proof scenes. */
export class Attachments extends Constraints<Container> {
  constructor(root: Container, isDerived?: (node: Container) => boolean) {
    super(
      root,
      (node, pose) => {
        if (node.x !== pose.x || node.y !== pose.y) node.position.set(pose.x, pose.y);
        if (node.rotation !== pose.angle) node.rotation = pose.angle;
        if (node.scale.x !== pose.sx || node.scale.y !== pose.sy) node.scale.set(pose.sx, pose.sy);
      },
      isDerived,
    );
  }
}
