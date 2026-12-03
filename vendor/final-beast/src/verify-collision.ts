import { proveCollisionObservation } from "./collision-observation.proof";
import { proveCollisionQueries } from "./collision-query.proof";
import { openNapeCollisionQueries } from "./collision-nape";
import { proveBlockingMotion } from "./motion-blocking.proof";

const queries = openNapeCollisionQueries();

console.log(
  JSON.stringify(
    {
      artifact: "@newkrok/nape-js@3.43.5",
      queries: proveCollisionQueries(queries),
      blocking: await proveBlockingMotion(queries),
      observation: await proveCollisionObservation(queries),
    },
    null,
    2,
  ),
);
