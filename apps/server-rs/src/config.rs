//! Environment variables, with the same names, ranges and defaults as always.

use std::collections::HashMap;

pub struct Config {
    pub env: String,
    pub port: u16,
    pub origins: Vec<String>,
    pub max_rooms: usize,
    pub turn_timeout: u32,
    pub reconnect_grace_ms: i64,
    /// Lines below this level are not written; the numbers are those of pino.
    pub log_level: u32,
    pub randomize_flip_pairs: bool,
    /// Optional path to persist active rooms across restarts (e.g. `/data/rooms.bin`).
    pub state_file: Option<String>,
    /// Optional Redis URL to persist active rooms across restarts (e.g. `redis://redis:6379`).
    pub redis_url: Option<String>,
}

impl Config {
    /// Variables of the process win over a `.env` file in the working directory.
    pub fn load() -> Result<Self, String> {
        let mut vars = std::fs::read_to_string(".env").map(|text| parse_env_file(&text)).unwrap_or_default();
        vars.extend(
            std::env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))),
        );
        Self::from_vars(&vars)
    }

    fn from_vars(vars: &HashMap<String, String>) -> Result<Self, String> {
        let text = |name: &str, default: &str| vars.get(name).cloned().unwrap_or_else(|| default.to_owned());
        let number = |name: &str, default: i64, min: i64, max: i64| match vars.get(name) {
            None => Ok(default),
            Some(value) => match value.trim().parse() {
                Ok(number) if (min..=max).contains(&number) => Ok(number),
                _ => Err(format!("{name} must be a whole number from {min} to {max}")),
            },
        };
        let choice = |name: &str, default: &str, allowed: &[&str]| {
            let value = text(name, default);
            if allowed.contains(&value.as_str()) {
                Ok(value)
            } else {
                Err(format!("{name} must be one of {}", allowed.join(", ")))
            }
        };

        let env = choice("NODE_ENV", "development", &["development", "test", "production"])?;
        let origins: Vec<String> = text("CORS_ORIGINS", "http://localhost:3000")
            .split(',')
            .map(|origin| origin.trim().to_owned())
            .filter(|origin| !origin.is_empty())
            .collect();
        if origins.is_empty() {
            return Err("CORS_ORIGINS must name at least one origin".to_owned());
        }
        const LEVELS: [&str; 7] = ["trace", "debug", "info", "warn", "error", "fatal", "silent"];
        let level = choice("LOG_LEVEL", "info", &LEVELS)?;
        let opt_text = |name: &str| vars.get(name).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        Ok(Self {
            port: number("PORT", 2567, 1, 65_535)? as u16,
            origins,
            max_rooms: number("MAX_ROOMS", 100, 1, 100_000)? as usize,
            turn_timeout: number("TURN_TIMEOUT_DEFAULT", 30, 10, 120)? as u32,
            reconnect_grace_ms: number("RECONNECT_GRACE_SEC", 60, 0, 600)? * 1000,
            log_level: LEVELS.iter().position(|name| *name == level).map_or(30, |index| index as u32 * 10 + 10),
            randomize_flip_pairs: env == "production" || choice("RANDOMIZE_FLIP_PAIRS", "0", &["0", "1"])? == "1",
            state_file: opt_text("STATE_FILE"),
            redis_url: opt_text("REDIS_URL"),
            env,
        })
    }
}

fn parse_env_file(text: &str) -> HashMap<String, String> {
    let line = |line: &str| {
        let line = line.trim();
        let (name, value) = line.strip_prefix("export ").unwrap_or(line).split_once('=')?;
        let value = value.trim();
        let quoted = ['"', '\'', '`'].iter().find_map(|quote| value.strip_prefix(*quote)?.split_once(*quote));
        let value = match quoted {
            Some((inside, _)) => inside,
            None => value.split('#').next().unwrap_or("").trim_end(),
        };
        (!name.starts_with('#')).then(|| (name.trim().to_owned(), value.to_owned()))
    };
    text.lines().filter_map(line).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_env_file() {
        let vars = parse_env_file(
            "# note\nPORT=8080 # web\nexport CORS_ORIGINS=\"https://a.example, https://b.example\"\n\nMAX_ROOMS='7'\n",
        );
        let config = Config::from_vars(&vars).ok().unwrap();
        assert_eq!((config.port, config.max_rooms, config.turn_timeout), (8080, 7, 30));
        assert_eq!(config.origins, ["https://a.example", "https://b.example"]);
        assert!(!config.randomize_flip_pairs);
    }

    #[test]
    fn has_defaults_that_are_safe_in_production() {
        let config = Config::from_vars(&HashMap::new()).ok().unwrap();
        assert_eq!((config.env.as_str(), config.port, config.log_level), ("development", 2567, 30));
        assert_eq!(config.origins, ["http://localhost:3000"]);
        assert_eq!((config.max_rooms, config.turn_timeout, config.reconnect_grace_ms), (100, 30, 60_000));
        assert!(!config.randomize_flip_pairs);
    }

    #[test]
    fn refuses_values_out_of_range() {
        for (name, value) in [
            ("PORT", "0"),
            ("PORT", "x"),
            ("NODE_ENV", "prod"),
            ("CORS_ORIGINS", " , "),
            ("MAX_ROOMS", "100001"),
            ("TURN_TIMEOUT_DEFAULT", "2"),
            ("RECONNECT_GRACE_SEC", "601"),
            ("LOG_LEVEL", "loud"),
            ("RANDOMIZE_FLIP_PAIRS", "yes"),
        ] {
            assert!(
                Config::from_vars(&HashMap::from([(name.to_owned(), value.to_owned())])).is_err(),
                "{name}={value}"
            );
        }
        let production = HashMap::from([("NODE_ENV".to_owned(), "production".to_owned())]);
        assert!(Config::from_vars(&production).is_ok_and(|config| config.randomize_flip_pairs));
    }
}
