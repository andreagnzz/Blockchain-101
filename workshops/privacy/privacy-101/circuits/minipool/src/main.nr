// Part 8 starter circuit. Fill in the TODOs.
//
// hash_2([a, b]) and hash_1([a]) are the Poseidon hashes used on-chain by
// IncrementalMerkleTree.sol and off-chain by scripts/lib/pool.ts.
use poseidon::poseidon::bn254::{hash_1, hash_2};

global LEVELS: u32 = 20;

/// Root of the Merkle tree containing `leaf` at position `index`.
/// siblings[i] is the sibling of the node at level i (level 0 = leaves).
fn compute_root(leaf: Field, siblings: [Field; LEVELS], index: Field) -> Field {
    // Bit i of the index tells whether the node at level i is a right child.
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

// The order of the public inputs here is the order your contract must use
// when it calls the verifier: root, nullifier_hash, recipient, relayer, fee.
fn main(
    nullifier: Field,
    secret: Field,
    path_siblings: [Field; LEVELS],
    path_index: Field,
    root: pub Field,
    nullifier_hash: pub Field,
    recipient: pub Field,
    relayer: pub Field,
    fee: pub Field,
) {
    let commitment = hash_2([nullifier, secret]);
    assert(hash_1([nullifier]) == nullifier_hash);
    assert(compute_root(commitment, path_siblings, path_index) == root);

    // recipient, relayer and fee take no part in the statement. Being public
    // inputs, they are bound to the proof: changing one invalidates it.
    let _ = recipient * relayer * fee;
}

#[test]
fn test_single_leaf() {
    // A tree whose only leaf is the note (1, 2).
    let nullifier = 1;
    let secret = 2;
    let mut siblings = [0; LEVELS];
    let mut zero = 0;
    let mut root = hash_2([nullifier, secret]);
    for i in 0..LEVELS {
        siblings[i] = zero;
        root = hash_2([root, zero]);
        zero = hash_2([zero, zero]);
    }
    main(nullifier, secret, siblings, 0, root, hash_1([nullifier]), 3, 4, 5);
}

// A tree with the leaves hash_2([1, 2]) at index 0 and 7 at index 1.
fn two_leaf_tree() -> ([Field; LEVELS], Field) {
    let mut siblings = [0; LEVELS];
    siblings[0] = 7;
    let mut zero = 0;
    let mut root = hash_2([hash_2([1, 2]), 7]);
    for i in 1..LEVELS {
        siblings[i] = hash_2([zero, zero]);
        zero = siblings[i];
        root = hash_2([root, zero]);
    }
    (siblings, root)
}

#[test]
fn test_right_child() {
    // Leaf 7 sits at index 1: its sibling is the note commitment.
    let (siblings, root) = two_leaf_tree();
    let mut other = siblings;
    other[0] = hash_2([1, 2]);
    assert(compute_root(7, other, 1) == root);
}

#[test(should_fail)]
fn test_wrong_secret() {
    let (siblings, root) = two_leaf_tree();
    main(1, 3, siblings, 0, root, hash_1([1]), 3, 4, 5);
}

#[test(should_fail)]
fn test_wrong_sibling() {
    let (mut siblings, root) = two_leaf_tree();
    siblings[5] += 1;
    main(1, 2, siblings, 0, root, hash_1([1]), 3, 4, 5);
}

#[test(should_fail)]
fn test_wrong_nullifier_hash() {
    let (siblings, root) = two_leaf_tree();
    main(1, 2, siblings, 0, root, hash_1([2]), 3, 4, 5);
}

#[test(should_fail)]
fn test_wrong_index() {
    let (siblings, root) = two_leaf_tree();
    main(1, 2, siblings, 1, root, hash_1([1]), 3, 4, 5);
}
