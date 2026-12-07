//! The rig builder in Rust (doc 19, engine split): the work done before a character ships (geometry,
//! weights, image work, checks). Posing stays in the TypeScript player (`runtime/src/core/rig/`);
//! when the builder needs a pose or a picture it asks the player through the node bridge
//! (`anim_tool`). Each job moves here from TypeScript with a parity test (`anim_tool::parity`)
//! and the TypeScript copy is deleted once nothing uses it.
//!
//! - [`png`]: PNG read and write.
//! - [`geom`]: outlines, triangulation, pinning.
//! - [`mesh`]: meshes and weights for bendy pieces, `remesh` after joints move.
//! - [`atlas`]: packing parts onto one page (shelves, or free rectangles with Spine's settings).
//! - [`scene`]: crops, cuts, in-place parts, the stack check and the lift test.
//! - [`style`]: style card, drift against it, key-colour removal.
//! - [`controls`]: shape keys, handles, follows, points, hit shapes, masks, mix times and their checks.
//! - [`dangles`]: long, thin pieces that should dangle, found from their shape.
//! - [`fit`]: a template's joints placed on layered parts.
//! - [`looksheet`]: look-sheet guides and cutting a drawn sheet back into looks.
//! - [`draw`]: flat fills and lines for guide pictures.
//! - [`lint`]: the move checks, judged on what the player baked.
//! - [`measure`]: timing numbers for a move, from how it was keyed.
//! - [`kit`]: the rig kit (doc 27): cut, ask, fit, compose, build, audit, run in the research venv.

pub mod atlas;
pub mod controls;
pub mod dangles;
pub mod draw;
pub mod fit;
pub mod geom;
pub mod kit;
pub mod lint;
pub mod looksheet;
pub mod measure;
pub mod mesh;
pub mod png;
pub mod scene;
pub mod style;
