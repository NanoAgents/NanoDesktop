//! Which row of a level starts next: the free one furthest behind its share
//! of everything the level has started. A row that was limited or out of
//! slots catches up as soon as it can, so the shares hold for the whole run.

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Candidate<'a> {
    pub id: &'a str,
    pub share: u32,
    /// Launches that did, or are doing, their work.
    pub started: u32,
    /// Neither limited nor blocked.
    pub able: bool,
    /// Able, and a slot is free.
    pub free: bool,
}

/// The next row, or `None` when no row can start now. Rows without a share
/// work, evenly, only while no row with one is able.
#[must_use]
pub fn pick<'a>(rows: &[Candidate<'a>]) -> Option<&'a str> {
    let spare = !rows.iter().any(|row| row.able && row.share > 0);
    let weight = |row: &Candidate<'_>| i64::from(if spare { 1 } else { row.share });
    let pool = || rows.iter().filter(|row| row.able && weight(row) > 0);
    let total: i64 = pool().map(weight).sum();
    let next: i64 = pool().map(|row| i64::from(row.started)).sum::<i64>() + 1;
    let owed = |row: &Candidate<'_>| weight(row) * next - i64::from(row.started) * total;
    let mut chosen: Option<&Candidate<'a>> = None;
    for row in pool().filter(|row| row.free) {
        if chosen.is_none_or(|best| owed(row) > owed(best)) {
            chosen = Some(row);
        }
    }
    chosen.map(|row| row.id)
}

/// Closes every row that already has its whole part of `waiting` more tasks,
/// so the others are waited for instead of being replaced.
pub fn hold_parts(rows: &mut [Candidate<'_>], waiting: usize) {
    let total: u64 = rows
        .iter()
        .filter(|row| row.able)
        .map(|row| u64::from(row.share))
        .sum();
    if total == 0 {
        return;
    }
    let all = rows
        .iter()
        .filter(|row| row.able)
        .map(|row| u64::from(row.started))
        .sum::<u64>()
        + waiting as u64;
    for row in rows {
        row.free &= u64::from(row.started) < (all * u64::from(row.share)).div_ceil(total);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all<'a>(rows: &[(&'a str, u32)]) -> Vec<Candidate<'a>> {
        rows.iter()
            .map(|(id, share)| Candidate {
                id,
                share: *share,
                started: 0,
                able: true,
                free: true,
            })
            .collect()
    }

    fn launch(rows: &mut [Candidate<'_>], times: u32) {
        for _ in 0..times {
            let id = pick(rows).unwrap();
            rows.iter_mut().find(|row| row.id == id).unwrap().started += 1;
        }
    }

    fn deviation(shares: &[(&str, u32)], launches: u32) -> f64 {
        let mut rows = all(shares);
        let total: u32 = shares.iter().map(|row| row.1).sum();
        let mut worst = 0.0_f64;
        for launched in 1..=launches {
            launch(&mut rows, 1);
            for row in &rows {
                let target = f64::from(launched) * f64::from(row.share) / f64::from(total);
                worst = worst.max((target - f64::from(row.started)).abs());
            }
        }
        worst
    }

    #[test]
    fn shares_hold_at_every_moment() {
        assert!(deviation(&[("a", 100)], 50) < 0.001);
        assert!(deviation(&[("a", 50), ("b", 30), ("c", 20)], 500) < 1.3);
        assert!(deviation(&[("a", 47), ("b", 47), ("c", 2), ("d", 2), ("e", 2)], 500) < 1.7);
        let many: Vec<(String, u32)> = (0..40).map(|n| (format!("r{n}"), 1 + n % 7)).collect();
        let many: Vec<(&str, u32)> = many
            .iter()
            .map(|(id, share)| (id.as_str(), *share))
            .collect();
        assert!(deviation(&many, 2000) < 2.5);
    }

    #[test]
    fn a_row_that_was_away_catches_up() {
        let mut rows = all(&[("away", 50), ("here", 50)]);
        rows[0].able = false;
        rows[0].free = false;
        launch(&mut rows, 10);
        rows[0].able = true;
        assert_eq!(pick(&rows), Some("here"));
        rows[0].free = true;
        launch(&mut rows, 10);
        assert_eq!((rows[0].started, rows[1].started), (10, 10));
    }

    #[test]
    fn a_spare_row_works_only_alone() {
        let mut rows = all(&[("main", 100), ("spare", 0)]);
        launch(&mut rows, 20);
        assert_eq!(rows[1].started, 0);
        rows[0].free = false;
        assert_eq!(pick(&rows), None);
        rows[0].able = false;
        assert_eq!(pick(&rows), Some("spare"));
    }

    #[test]
    fn a_held_part_waits_for_its_row() {
        let mut rows = all(&[("slow", 50), ("fast", 50)]);
        rows[0].free = false;
        rows[1].started = 5;
        hold_parts(&mut rows, 5);
        assert_eq!(pick(&rows), None);
        rows[0].able = false;
        rows[1].free = true;
        hold_parts(&mut rows, 5);
        assert_eq!(pick(&rows), Some("fast"));
    }
}
