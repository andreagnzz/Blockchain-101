use poseidon::poseidon::bn254::{hash_1, hash_2};

global LEVELS: u32 = 20;

fn compute_root(leaf: Field, siblings: [Field; LEVELS], index: Field) -> Field {
    let index_bits: [bool; LEVELS] = index.to_le_bits();
    let mut node = leaf;
    for i in 0..LEVELS {
        node = if index_bits[i] {
            hash_2([siblings[i], node])
        } else {
            hash_2([node, siblings[i]])
        };
    }
    node
}

// Public inputs, in the order the contract passes them to the verifier:
// root, association_root, nullifier_hash, recipient, relayer, fee.
fn main(
    nullifier: Field,
    secret: Field,
    path_siblings: [Field; LEVELS],
    path_index: Field,
    association_siblings: [Field; LEVELS],
    association_index: Field,
    root: pub Field,
    association_root: pub Field,
    nullifier_hash: pub Field,
    recipient: pub Field,
    relayer: pub Field,
    fee: pub Field,
) {
    let commitment = hash_2([nullifier, secret]);
    assert(hash_1([nullifier]) == nullifier_hash);
    assert(compute_root(commitment, path_siblings, path_index) == root);
    assert(compute_root(commitment, association_siblings, association_index) == association_root);

    let _ = recipient * relayer * fee;
}

// The same commitment is the leaf of both trees: here the pool tree and the
// association tree hold only the note (1, 2).
fn single_leaf_root() -> ([Field; LEVELS], Field) {
    let mut siblings = [0; LEVELS];
    let mut zero = 0;
    let mut root = hash_2([1, 2]);
    for i in 0..LEVELS {
        siblings[i] = zero;
        root = hash_2([root, zero]);
        zero = hash_2([zero, zero]);
    }
    (siblings, root)
}

#[test]
fn test_both_trees() {
    let (siblings, root) = single_leaf_root();
    main(1, 2, siblings, 0, siblings, 0, root, root, hash_1([1]), 3, 4, 5);
}

#[test(should_fail)]
fn test_not_in_association_set() {
    let (siblings, root) = single_leaf_root();
    main(1, 2, siblings, 0, siblings, 0, root, root + 1, hash_1([1]), 3, 4, 5);
}
