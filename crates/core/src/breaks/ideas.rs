//! What to do during a break, shown one at a time on the break screen.

use serde::Serialize;

use super::settings::BreakKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct BreakIdea {
    pub title: &'static str,
    pub text: &'static str,
}

const EYE: [BreakIdea; 6] = [
    BreakIdea { title: "Look far away", text: "Find something at least 20 feet away and rest your eyes on it." },
    BreakIdea { title: "Blink slowly", text: "Close your eyes fully, then open them. Do it ten times." },
    BreakIdea { title: "Out the window", text: "Look outside and follow something that moves." },
    BreakIdea { title: "Palm your eyes", text: "Rub your hands warm and cup them over your closed eyes." },
    BreakIdea { title: "Trace a square", text: "Move your eyes slowly around the edges of the room." },
    BreakIdea { title: "Unclench", text: "Relax your jaw, drop your shoulders, and breathe out slowly." },
];

const LONG: [BreakIdea; 6] = [
    BreakIdea { title: "Stand up", text: "Get up and walk around. Fetch some water on the way." },
    BreakIdea { title: "Stretch your back", text: "Reach up high, then fold forward and let your arms hang." },
    BreakIdea { title: "Roll your shoulders", text: "Ten slow circles backwards, then ten forwards." },
    BreakIdea { title: "Open the window", text: "Get some fresh air and look at the sky for a minute." },
    BreakIdea { title: "Loosen your wrists", text: "Shake out your hands, then stretch each finger back gently." },
    BreakIdea { title: "Go for a lap", text: "Walk to the far end of the room, or the building, and back." },
];

/// A stable pick for a given moment, so every display shows the same idea.
pub fn idea_for(kind: BreakKind, started_at_ms: i64) -> BreakIdea {
    let ideas = match kind {
        BreakKind::Eye => &EYE,
        BreakKind::Long => &LONG,
    };
    ideas[(started_at_ms.div_euclid(1000) as usize) % ideas.len()]
}
