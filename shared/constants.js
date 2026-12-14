// Dimensions and tuning shared by the browser and the server.
// Units: metres, seconds. Origin: centre of the table surface.
// x across the table, y up, z along it. The local player stands at +z.

export const TABLE = {
  L: 2.74,
  W: 1.525,
  HL: 1.37, // half length
  HW: 0.7625, // half width
  H: 0.76, // surface height above the floor
};

export const NET = {
  H: 0.1525,
  OVERHANG: 0.1525, // how far the net sticks out past each side of the table
};

export const BALL_R = 0.024;

export const PHYS = {
  G: 5.0, // reduced gravity keeps rallies readable
  DT: 1 / 240,
  E_TABLE: 0.9, // vertical restitution on the table
  F_TABLE: 0.96, // horizontal speed kept through a table bounce
  E_FLOOR: 0.62,
  F_FLOOR: 0.8,
};

export const PADDLE = {
  PLANE_Z: 1.49, // the paddle moves on the vertical plane z = PLANE_Z
  R: 0.1, // blade radius as drawn (a little larger than a real one)
  HIT_R: 0.145, // ball centre within this distance of paddle centre is a hit
  CLEAN: 0.58, // fraction of HIT_R that counts as a clean contact
  // Contact can happen while the ball is between REACH_FRONT before the plane
  // and REACH_BACK past it; after that it has got past the paddle.
  REACH_FRONT: 0.12,
  REACH_BACK: 0.07,
  X_MAX: 1.15,
  Y_MIN: -0.12,
  Y_MAX: 0.78,
};

export const SWING = {
  V_FULL: 4.0, // upward paddle speed (m/s) that gives full power
  BASE_POWER: 0.3, // power of a still paddle
  MAX_POWER: 1.22, // anything above 1 overshoots the table
  AIM: 0.32, // metres of sideways aim per m/s of sideways paddle speed
  AIM_MAX: 0.66, // a clean hit never aims wider than this (table half width is 0.76)
  REACH_X: 0.92, // ... and never crosses the far paddle plane wider than this
  POS_AIM: 0.32, // how much the contact x carries over to the landing x
  T_SLOW: 0.98, // flight time to the bounce at zero power
  T_FAST: 0.5, // ... and at full power
  DEPTH_MIN: 0.5, // landing distance past the net at zero power
  DEPTH_MAX: 1.15, // ... and at full power
  OVERHIT: 1.3, // extra depth per unit of power above 1
  NET_MARGIN: 0.03, // clearance over the net that a clean shot is lifted to
};

export const SERVE = {
  Y: 0.3, // height the ball is struck at
  Z: PADDLE.PLANE_Z - 0.05,
  X_MAX: 0.55, // serve position and aim stay inside this half width
  BOUNCE_Z: 0.72, // first bounce, on the server's own side
  DEPTH_MIN: 0.65,
  DEPTH_MAX: 1.08,
  AUTO_MS: 10000, // the client serves for you after this long
};

export const RULES = {
  POINTS: 11,
  SERVES_EACH: 2,
};

// Server timing (milliseconds).
export const TIMING = {
  START_DELAY: 2600,
  POINT_PAUSE: 1900,
  RALLY_TIMEOUT: 7000,
  SERVE_TIMEOUT: 20000,
  RESUME_GRACE: 15000, // how long a dropped player's seat is kept
  RESUME_DELAY: 1500, // pause before the point is replayed once they are back
};

// Quick reactions a player can send during an online match, by index.
export const EMOTES = ['Nice shot!', 'Oops!', 'Wow!', 'Good game'];

// How a shot can end. FAULTS cost the hitter the point; the rest cost the receiver.
export const FAULTS = ['net', 'out', 'own', 'serve'];
export const MISSES = ['miss', 'double', 'timeout'];
