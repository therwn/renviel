//! Five-field cron (minute hour day-of-month month day-of-week) for scheduled
//! tasks: the twin of `src/lib/cron.ts`, which computes the run times. Here a
//! saved expression is checked: its syntax, its ranges, and that it never runs
//! more often than `automations::MIN_INTERVAL_MIN`.

/// One field's values, or None when it isn't valid.
fn field(text: &str, lo: u32, hi: u32) -> Option<Vec<u32>> {
    let mut out = std::collections::BTreeSet::new();
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (r, Some(s.parse::<u32>().ok().filter(|s| *s >= 1)?)),
            None => (part, None),
        };
        let (a, b) = if range == "*" {
            (lo, hi)
        } else if let Some((x, y)) = range.split_once('-') {
            (num(x)?, num(y)?)
        } else {
            let x = num(range)?;
            // `5/15` = from 5, every 15
            (x, if step.is_some() { hi } else { x })
        };
        if a < lo || b > hi || a > b {
            return None;
        }
        let step = step.unwrap_or(1) as usize;
        out.extend((a..=b).step_by(step));
    }
    Some(out.into_iter().collect())
}

fn num(s: &str) -> Option<u32> {
    (!s.is_empty() && s.chars().all(|c| c.is_ascii_digit())).then(|| s.parse().ok()).flatten()
}

/// The expression with single spaces, when all five fields are valid.
pub fn normalize(expr: &str) -> Option<String> {
    let f: Vec<&str> = expr.split_whitespace().collect();
    if f.len() != 5 {
        return None;
    }
    field(f[0], 0, 59)?;
    field(f[1], 0, 23)?;
    field(f[2], 1, 31)?;
    field(f[3], 1, 12)?;
    field(f[4], 0, 7)?;
    Some(f.join(" "))
}

/// The shortest gap between two runs, in minutes, over a day and across
/// midnight (days only ever lengthen it).
pub fn min_gap(expr: &str) -> Option<u32> {
    let f: Vec<&str> = expr.split_whitespace().collect();
    if f.len() != 5 {
        return None;
    }
    let minutes = field(f[0], 0, 59)?;
    let hours = field(f[1], 0, 23)?;
    let mut times: Vec<u32> = hours.iter().flat_map(|h| minutes.iter().map(move |m| h * 60 + m)).collect();
    times.sort_unstable();
    if times.len() <= 1 {
        return Some(24 * 60);
    }
    let mut gap = times[0] + 24 * 60 - times[times.len() - 1];
    for w in times.windows(2) {
        gap = gap.min(w[1] - w[0]);
    }
    Some(gap)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_are_checked() {
        assert_eq!(normalize("  0  9 * *  1-5 "), Some("0 9 * * 1-5".into()));
        for ok in ["*/30 * * * *", "0 9,18 1 */2 7", "15 8-17/3 * * 1-5", "5/15 * * * *"] {
            assert!(normalize(ok).is_some(), "{ok}");
        }
        for bad in ["", "* * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "1-0 * * * *", "*/0 * * * *", "a * * * *", "* * * * * *"] {
            assert!(normalize(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn the_shortest_gap_is_measured_across_midnight() {
        assert_eq!(min_gap("0 9 * * *"), Some(1440));
        assert_eq!(min_gap("*/30 * * * *"), Some(30));
        assert_eq!(min_gap("*/15 * * * *"), Some(15));
        assert_eq!(min_gap("0,45 * * * *"), Some(15));
        assert_eq!(min_gap("50 23 * * *"), Some(1440));
        assert_eq!(min_gap("50 23,0 * * *"), Some(60), "23:50 to 00:50");
    }
}
