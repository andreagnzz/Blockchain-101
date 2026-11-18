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

## Partie 6 : vote anonyme avec Semaphore

### La solution en bref
- `contracts/voting/Voting.sol` crée son groupe Semaphore dans le constructeur, ce qui le rend admin du groupe (vérifié par `submitVoting`). `ballotId = keccak256(chainid, address(this))` sert de scope à toutes les preuves.
- `join` ajoute un identity commitment au groupe.
- `vote` vérifie d'abord `scope == ballotId`, puis `message <= 1`, puis appelle `semaphore.validateProof`, qui vérifie la preuve et consomme le nullifier, et enfin incrémente `tally`. `vote` n'utilise jamais `msg.sender`.
- `scripts/voting-solve.ts` déploie, inscrit 3 identités, vote (ex3), tente un double vote avec la même identité (ex4) et une preuve faite pour un autre scope (ex5).

### Le concept de confidentialité
Une identité est un secret. Seul son engagement (un hash) entre dans le groupe, qui est un arbre de Merkle (LeanIMT, Poseidon). La preuve dit « je connais le secret d'une des feuilles sous cette racine » sans dire laquelle. Le nullifier vaut `hash(secret, scope)` : même identité et même scrutin donnent le même nullifier, ce qui empêche de voter deux fois, sans révéler qui vote.

### Pièges
- Vérifier le scope dans le contrat. `validateProof` accepte une preuve valide pour n'importe quel scope, et un autre scope donne un nullifier neuf, donc un second vote.
- Le groupe hors-chaîne doit contenir les membres dans le même ordre que sur la chaîne, sinon la racine diffère. Le script compare sa racine à `getMerkleTreeRoot` avant de prouver. Il reconstruit le groupe depuis ses propres engagements, car le RPC gratuit limite `eth_getLogs` à 10 blocs.
- ex4 demande l'autre option avec la même identité, ex5 une identité qui n'a pas encore voté.

### Résultats sur Sepolia : 6 / 6 points
| Élément | Adresse ou transaction |
|---|---|
| `Voting` | `0xBE8a16861bBC5c33D0Df7F702399E704D04f5c40` |
| ex1 `submitVoting` | `0x76dc6d5f3f6c8a96319f2272d59bacfc2f2ec4817a0fca72d15ca23fe6d1ee83` |
| ex2 `ex2_members` | `0x4d144a86f907b3c1dbf65c48762f018dc2d2a0ea15b16f43e87453372c608de1` |
| ex3 `ex3_vote` | `0xcd0cf511864aaf3bc6942ab3643962c1a28b32e4fb4bf063e2898647940db051` |
| ex4 `ex4_doubleVote` | `0x8e825e247d4ce9081d76c1144cf0fb968772ac231a46c3c0d73a5ece33b2efe7` |
| ex5 `ex5_wrongScope` | `0x829e04540f7aa1fda110c06b5accc4794da567196078757d33b800f613a5f01f` |

Les identités Semaphore sont dans `~/.privacy101/logs/part6-sepolia.log` (hors du repo, `chmod 600`).

### Questions
1. **Où est passé l'anonymat ?** La preuve est anonyme, la transaction ne l'est pas : `ex3_vote` part de mon adresse étudiante, et l'evaluator enregistre le nullifier et l'option avec cette adresse. Une preuve anonyme ne protège que si l'émetteur de la transaction ne trahit pas le votant (relayer, adresse sans lien).
2. **Le `join` relie mon adresse à un engagement.** Ce n'est pas grave : la preuve de vote ne dit pas quelle feuille est utilisée, et le nullifier ne se relie pas à l'engagement sans le secret. On sait qui est membre, pas qui a voté quoi.
3. **Voter juste après le join, à deux membres** : l'anonymity set vaut 2, donc une chance sur deux, et le timing réduit encore l'ambiguïté. C'est la corrélation temporelle de la partie 1 (exercice 3) : il faut attendre que le groupe grossisse.
4. **Un camarade peut relayer ma preuve** : le message (le vote) et le scope sont des entrées publiques liées à la preuve. S'il les change, la vérification échoue. Il peut seulement la soumettre telle quelle ou la censurer.
5. **Pourquoi l'exercice 5** : sans contrôle du scope, une preuve faite pour un autre scrutin sur le même groupe, avec un nullifier différent, serait acceptée. Un membre pourrait voter autant de fois qu'il invente de scopes, et un attaquant pourrait rejouer ici des preuves faites ailleurs.
6. **Groupe et scope dans un mixer** : le groupe est l'arbre des dépôts (les commitments des notes). Le scope est le pool lui-même : le nullifier dérive de la note, donc chaque dépôt ne se retire qu'une fois (voir la partie 8).
7. **MACI** : les votes sont chiffrés pour un coordinateur, et un votant peut changer de clé ou de vote plus tard, en secret. Un acheteur ne peut donc pas vérifier que le vote qu'on lui montre est le vote final. Le coordinateur publie le résultat avec une preuve zk-SNARK de dépouillement correct, mais il reste un point de confiance pour la confidentialité.
