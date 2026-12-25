//! What a model makes of a photo or a face, as numbers. How two of them compare is all that they say, so they're
//! kept as whole ones from -127 to 127, a byte each.

/// `None` when they are all zeros, or none.
pub fn kept(numbers: &[f32]) -> Option<Vec<u8>> {
    let most = numbers.iter().fold(0_f32, |most, own| most.max(own.abs()));
    // Halves go up, as v0.5 has it
    (most > 0. && most.is_finite()).then(|| numbers.iter().map(|own| (f64::from(*own) / f64::from(most) * 127. + 0.5).floor() as i8 as u8).collect())
}

pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    // Eight at a time: it's where nearly all the time goes when many are compared
    let ((a, rest_a), (b, rest_b)) = (a.as_chunks::<8>(), b.as_chunks::<8>());
    let rest: f32 = rest_a.iter().zip(rest_b).map(|(a, b)| a * b).sum();
    let mut sums = [0_f32; 8];
    for (a, b) in a.iter().zip(b) {
        for at in 0..8 {
            sums[at] += a[at] * b[at];
        }
    }
    sums.iter().sum::<f32>() + rest
}

/// Made as long as 1, so that the product of two says how alike they are, from -1 to 1. Zeros stay zeros.
pub fn unit(mut numbers: Vec<f32>) -> Vec<f32> {
    let long = dot(&numbers, &numbers).sqrt();
    if long > 0. {
        numbers.iter_mut().for_each(|own| *own /= long);
    }
    numbers
}

/// The same for those that were kept.
pub fn unit_of(kept: &[u8]) -> Vec<f32> {
    unit(kept.iter().map(|own| f32::from(*own as i8)).collect())
}

pub fn sum_of(all: &[Vec<f32>]) -> Vec<f32> {
    let mut sum = vec![0.; all.first().map_or(0, Vec::len)];
    all.iter().for_each(|own| add(&mut sum, own));
    sum
}

pub fn add(sum: &mut [f32], other: &[f32]) {
    sum.iter_mut().zip(other).for_each(|(own, other)| *own += other);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_kept_in_a_byte_each_and_still_compare_the_same() {
        let numbers = [0.5, -2., 1.25, 0., 0.003, 1., -0.5, 0.25, 2.];
        assert_eq!(kept(&numbers).unwrap().iter().map(|own| *own as i8).collect::<Vec<_>>(), [32, -127, 79, 0, 0, 64, -32, 16, 127]);
        assert!((dot(&unit(numbers.to_vec()), &unit_of(&kept(&numbers).unwrap())) - 1.).abs() < 0.0001);
        assert_eq!((kept(&[0., 0.]), unit_of(&[0, 0])), (None, vec![0., 0.]));
    }
}
