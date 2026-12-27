//! Randomness for shuffles, ids and tokens: a small pool filled by the operating system.

#[cfg(not(feature = "replay"))]
mod source {
    use std::cell::RefCell;

    const POOL: usize = 2048;

    struct Pool {
        bytes: [u8; POOL],
        used: usize,
    }

    thread_local! {
        static STATE: RefCell<Pool> = const { RefCell::new(Pool { bytes: [0; POOL], used: POOL }) };
    }

    #[cfg(not(test))]
    fn refill(bytes: &mut [u8]) {
        getrandom::fill(bytes).expect("the operating system provides randomness");
    }

    #[cfg(test)]
    pub use seeded::{refill, seed};

    /// Lets a test play the same game again.
    #[cfg(test)]
    mod seeded {
        use std::cell::Cell;

        thread_local!(static SEED: Cell<u64> = const { Cell::new(0) });

        pub fn seed(seed: u64) {
            SEED.set(seed);
            super::STATE.with_borrow_mut(|pool| pool.used = super::POOL);
        }

        /// SplitMix64.
        pub fn refill(bytes: &mut [u8]) {
            for chunk in bytes.as_chunks_mut::<8>().0 {
                let state = SEED.get().wrapping_add(0x9e37_79b9_7f4a_7c15);
                SEED.set(state);
                let mixed = (state ^ state >> 30).wrapping_mul(0xbf58_476d_1ce4_e5b9);
                let mixed = (mixed ^ mixed >> 27).wrapping_mul(0x94d0_49bb_1331_11eb);
                *chunk = (mixed ^ mixed >> 31).to_le_bytes();
            }
        }
    }

    fn take<const N: usize>() -> [u8; N] {
        STATE.with_borrow_mut(|pool| {
            if pool.used + N > POOL {
                refill(&mut pool.bytes);
                pool.used = 0;
            }
            let mut out = [0; N];
            let taken = &mut pool.bytes[pool.used..pool.used + N];
            out.copy_from_slice(taken);
            // Used tokens and card ids must not linger in memory.
            taken.fill(0);
            pool.used += N;
            out
        })
    }

    pub fn shuffle_u32() -> u32 {
        u32::from_le_bytes(take())
    }
    pub fn card_id() -> [u8; 12] {
        take()
    }
    pub fn token() -> [u8; 24] {
        take()
    }
    pub fn bot_id() -> [u8; 8] {
        take()
    }
    pub fn session_id() -> [u8; 9] {
        take()
    }
    pub fn unit() -> f64 {
        (u64::from_le_bytes(take()) >> 11) as f64 / (1u64 << 53) as f64
    }
}

/// Hands out what another engine recorded, one stream per purpose.
#[cfg(feature = "replay")]
mod source {
    use std::cell::RefCell;
    use std::collections::VecDeque;

    thread_local! {
        static STREAMS: RefCell<[VecDeque<u8>; 5]> = const { RefCell::new([const { VecDeque::new() }; 5]) };
    }

    pub fn feed(stream: usize, bytes: &[u8]) {
        STREAMS.with_borrow_mut(|streams| streams[stream].extend(bytes));
    }

    fn take<const N: usize>(stream: usize) -> [u8; N] {
        STREAMS.with_borrow_mut(|streams| {
            std::array::from_fn(|_| streams[stream].pop_front().expect("the other engine used less randomness"))
        })
    }

    pub fn shuffle_u32() -> u32 {
        u32::from_le_bytes(take(0))
    }
    pub fn card_id() -> [u8; 12] {
        take(1)
    }
    pub fn token() -> [u8; 24] {
        take(2)
    }
    pub fn bot_id() -> [u8; 8] {
        take(3)
    }
    pub fn session_id() -> [u8; 9] {
        [0; 9]
    }
    pub fn unit() -> f64 {
        f64::from_le_bytes(take(4))
    }
}

pub use source::*;

pub fn pick<T: Copy>(items: &[T]) -> T {
    items[(unit() * items.len() as f64) as usize]
}

/// Fisher-Yates with unbiased Lemire sampling.
pub fn shuffle<T>(items: &mut [T]) {
    for index in (1..items.len()).rev() {
        let bound = index as u32 + 1;
        let mut wide = u64::from(shuffle_u32()) * u64::from(bound);
        if (wide as u32) < bound {
            let threshold = bound.wrapping_neg() % bound;
            while (wide as u32) < threshold {
                wide = u64::from(shuffle_u32()) * u64::from(bound);
            }
        }
        items.swap(index, (wide >> 32) as usize);
    }
}

#[cfg(all(test, not(feature = "replay")))]
mod tests {
    #[test]
    fn a_shuffle_keeps_every_item_and_reaches_every_position() {
        let mut seen = [[false; 5]; 5];
        for _ in 0..2_000 {
            let mut items = [0, 1, 2, 3, 4];
            super::shuffle(&mut items);
            for (position, item) in items.iter().enumerate() {
                seen[position][*item] = true;
            }
            items.sort_unstable();
            assert_eq!(items, [0, 1, 2, 3, 4]);
        }
        assert!(seen.iter().flatten().all(|reached| *reached));
    }
}
