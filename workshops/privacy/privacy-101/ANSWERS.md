# Privacy 101 : réponses

## Partie 8 : MiniPool avec Noir

### La solution en bref
- **Circuit** (`circuits/minipool/src/main.nr`) : la preuve établit trois faits. (1) `commitment = H(nullifier, secret)`, (2) `H(nullifier) == nullifier_hash`, (3) ce `commitment` est une feuille de l'arbre de racine `root`. `compute_root` remonte le chemin : à chaque niveau, le bit `i` de `path_index` dit si le nœud courant est un enfant droit (`hash(sibling, node)`) ou gauche (`hash(node, sibling)`).
- **Contrat** (`contracts/pool/MiniPool.sol`) : `deposit` exige exactement 0,001 ETH et insère la commitment. `withdraw` vérifie dans l'ordre : `fee <= DENOMINATION`, nullifier non dépensé, root connue, preuve valide. Il marque le nullifier dépensé **avant** de payer, puis envoie `DENOMINATION - fee` au destinataire et `fee` au relayer.
- **Bonus** : un second circuit (`circuits/minipool_association`) prouve en plus que la même commitment est dans l'arbre de l'evaluator (association set). `withdrawWithAssociation` refuse toute `associationRoot` que l'evaluator n'a pas publiée.

### Le concept de confidentialité
Le retrait ne révèle pas quelle feuille est la tienne : la preuve dit « je connais une feuille de cet arbre », jamais laquelle. Le nullifier hash est publié pour empêcher le double retrait, mais il ne se relie pas à la commitment sans connaître `nullifier`. C'est le même schéma que Zcash (notes et nullifiers) et Semaphore.

### Pièges
- `recipient`, `relayer` et `fee` sont des entrées publiques que le circuit n'utilise pas, mais elles lient la preuve : sans elles, quiconque voit la transaction dans le mempool remplace le destinataire et vole les fonds. L'ordre des entrées publiques dans le contrat doit être exactement celui de `main.nr` (`root, nullifier_hash, recipient, relayer, fee`), et celui du bonus (`root, association_root, nullifier_hash, recipient, relayer, fee`).
- Effets avant interactions : `isSpent` est mis à `true` avant les `call`, sinon un destinataire contrat peut rappeler `withdraw` (réentrance).
- Le vérifieur doit être régénéré et redéployé à chaque modification du circuit.
- `isKnownRoot(0)` est refusé : sinon une racine nulle serait acceptée.
- `deposit` refuse une commitment déjà utilisée (`isCommitted`), voir question 6.

### Tests et vérification
- `nargo test` dans `circuits/minipool` (6 tests dont 4 `should_fail` : mauvais secret, mauvais sibling, mauvais nullifier hash, mauvais index) et dans `circuits/minipool_association` (2 tests).
- `npx hardhat run scripts/pool-solve.ts` rejoue les étapes 2 à 7 et le bonus contre un `EvaluatorPool` déployé en local : 15 points (12 + 3 de bonus).

### Résultats sur Sepolia : 15 / 15 points (12 + bonus 3)
Adresse étudiante `0x526a28e84dF2cC9E7EbC0Cc5C846ACde0FA548CF`.

| Élément | Adresse ou transaction |
|---|---|
| `MiniPool` | `0xaF6005D7b8e490B42d7719f432755ef6F98E10cA` |
| `HonkVerifier` (circuit principal) | `0x765CF8bE0a6a2Ed5a20ce240A08cA88a6AAF72b7` |
| `HonkVerifier` (association) | `0xeA156FF596E967b6fD8b6df17A679de681f9208b` |
| Étape 3 `ex3_deposit` | premier run (hashes non journalisés ; points visibles via `exerciseProgression`) |
| Étape 4 `ex4_withdraw` | `0x6b0a0565b0c53c88af0240b3eaba5da67207a1cc050225479e8c0bebe934c598` (5,24 M gas) |
| Étape 5 `ex5_unknownRoot` | `0x9c6acdec46c838b031ed38ede9d5818b4d1f0e49ba6a8129207d9e009071a8ad` |
| Étape 6 `ex6_staleRoot` | `0x405a95ef0c7e87f6e8250fc51206e8b3dfb961531d55111ce1141114b469bdc9` |
| Étape 7 `ex7_relay` | `0xd6b047a15b018f8a6bd43446fe3cd58389d11e76f8f7e5d50c3f165723a3211b` |
| Bonus `requestApproval` | `0x96ff52c1e0cb03cd2fa9a5bfddf16174e0bee05007ea90e5eb49ee9f48eff0d8` |
| Bonus `bonus_association` | `0xf4a108bb778eb1410de8b265ba991de68247a7770e199f0ab453bda31fd878ae` |

Piège rencontré : le RPC gratuit limite `eth_getLogs` à 10 blocs, donc reconstruire l'arbre depuis les événements `Deposit` (méthode de `pool-prove.ts`) bloquait. Comme chaque preuve porte sur la feuille la plus récente, `pool-solve.ts` lit le chemin Merkle directement dans l'état du contrat : au niveau `i`, le frère vaut `filledSubtrees[i]` si le nœud est un enfant droit, sinon `zeros[i]`. Il recalcule la racine et la compare à `currentRoot()` lue au bloc du dépôt.

### Attaquer son propre pool
1. **Anonymity set** : 1 en pratique. Le pool ne contient que mes dépôts, donc n'importe quel retrait vient de moi.
2. **Dépôt et retrait à quelques minutes d'écart** : un observateur les relie par le temps. Avec un seul dépôt non dépensé, il n'y a même pas d'ambiguïté. L'anonymat demande un grand pool et du délai.
3. **Dénomination fixe** : sans elle, le montant est une empreinte (déposer 0,0137 puis retirer 0,0137 identifie la paire). Zcash et Privacy Pools cachent ou découpent les montants avec des engagements de valeur et des preuves d'équilibre ; ce circuit n'en a pas.
4. **Gas** : une adresse fraîche n'a pas d'ETH. Sans relayer, il faut l'approvisionner depuis une adresse connue, ce qui crée le lien que le pool devait casser. Avec le relayer (étape 7), le relayer avance le gas et prélève `fee` sur le retrait : le destinataire reçoit 0,0009 ETH et ne paie rien.
5. **`Deposit` avec index et timestamp** : l'index seul est peu parlant, mais le timestamp facilite la corrélation temporelle de la question 2. C'est un indice de plus, pas une fuite directe.
6. **Même commitment deux fois** : même nullifier, donc un seul des deux dépôts est retirable ; l'autre déposant perd 0,001 ETH. Mon contrat refuse le doublon. Contrepartie : un tiers qui copie une commitment vue dans le mempool peut bloquer ce dépôt, mais il perd son propre ETH et ne peut rien retirer.
7. **Si `H` n'est pas résistant aux collisions** : on forge une commitment qui entre en collision avec une feuille existante et on retire les fonds d'un autre. **Bug du vérifieur** : on forge des preuves et on vide le pool. **Cérémonie compromise** : Barretenberg (KZG) repose sur un SRS universel ; si le secret du setup fuit, on forge des preuves valides.
8. **Seul déposant approuvé** : l'association set vaut 1, donc l'anonymat aussi : le retrait est relié à toi, comme si le pool n'avait pas de preuve d'association.
