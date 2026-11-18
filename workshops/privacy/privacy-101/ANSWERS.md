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

## Partie 1 : désanonymiser

### Méthode
Pas d'explorateur ni de clé Etherscan : `scripts/tracing-solve.ts` lit les logs `Transfer` que Sepolia émet depuis l'adresse système `0xff…fe` pour **chaque** transfert d'ETH, y compris les transferts internes, donc les payouts des mixers. Sur la fenêtre de blocs du scénario (12118424 à 12118700, par tranches de 10 blocs à cause de la limite du RPC), on obtient le graphe complet des flux d'ETH, puis chaque heuristique devient une requête sur ce graphe. Le script ne fait que lire : les réponses ont été soumises à part, après vérification.

### Résultats sur Sepolia : 8 / 8 points, chaque exercice validé au premier essai
| Ex | Heuristique | Indice | Réponse | Transaction |
|---|---|---|---|---|
| 1 | Funding link | Seule entrée du burner : 0,00033 ETH | `0xD77D3428D7653A3FDf9E60cdDd1C9A92852d4F3D` | `0x8d71e805f87765889ace92a0ecb742530d872efa98bbff911302395163a1b30a` |
| 2 | Empreinte de montant | Un seul dépôt de 0,001180699 ETH, un bloc avant le payout | `0xA5899FD7AC86Eb563Db82Db06e5e6Ebc6686B0C2` | `0x78140af3f02deb0de5c04f453c4a0d2dd3805fb9d9732ee7b73222b3486e2a1b` |
| 3 | Timing | Dépôts @12118453 et @12118455 payés @12118456 et @12118457 ; seul le dépôt @12118459 est en attente avant le payout @12118460 | `0x79Aef7d5202b52217e06FF08Dce8C92Ed744618F` | `0xe56974c6d9271739ce775d5a0101e98fd45152807db06f093defa3364ee21e0f` |
| 4 | Gas money | Le destinataire neuf reçoit 0,00015 ETH de gas d'un déposant du mixer « crowd », un bloc avant son payout | `0x1a867f568BB606Ac508610D1483B984634d86D03` | `0xd66c0559e8bea23094727cc131ff25db41e00df135f4e87df9ea7179f5b4ab0e` |
| 5 | Clustering | 3 des 5 destinataires reversent 0,0005 ETH à la même adresse | `0x6607403256601E998d90C9F72425176525A23047` | `0xa7772bc17963e959b6596d3d92d6c4b8e70cc06ff0e8f0aa43778041ee4fd904` |

### Pièges
- Les payouts de mixers sont des transferts **internes** : ils n'apparaissent pas dans la liste des transactions du destinataire. Il faut l'onglet « Internal Transactions », ou ici les logs système.
- Chaque payout porte deux logs : le `Withdrawal` du mixer et le `Transfer` système. Il faut filtrer par adresse émettrice.
- Exercice 3 : raisonner sur l'ordre (bloc, puis index du log) des entrées et sorties, pas seulement sur les blocs. Les mixers étant déployés à `FROM_BLOCK`, aucun dépôt antérieur n'est possible.
- Ne pas soumettre au hasard : 3 essais seulement, et une mauvaise réponse ne revert pas.

### Questions
1. **Changement qui aurait suffi pour l'exercice 2** : une dénomination fixe (tous les dépôts et retraits du même montant), comme dans le `FixedMixer` et le `MiniPool` de la partie 8. L'empreinte de montant disparaît.
2. **Être un sur dix** : il faut 9 autres dépôts en attente en même temps que le sien. Ce nombre (10) s'appelle l'**anonymity set**.
3. **Gas sans lien pour l'exercice 4** : passer par un **relayer** qui soumet le retrait et prélève sa commission sur le montant retiré (étape 7 de la partie 8, Privacy Pools en partie 4). Le destinataire n'a besoin d'aucun ETH préalable.
4. **Ne faire confiance ni à l'honnêteté ni à la discrétion de l'opérateur** : (a) **non-custodial** : les fonds sont tenus par un contrat qui paie quiconque présente une preuve valide, l'opérateur ne peut ni voler ni censurer ; (b) **non-liabilité cryptographique** : le retrait prouve l'appartenance à l'ensemble des dépôts sans dire lequel (preuve ZK et nullifier), donc personne, opérateur compris, ne connaît le lien (parties 6 et 8).
5. **Heuristiques encore valables sur Bitcoin** : toutes. Le funding link (origine des UTXO), l'empreinte de montant, le timing, le comportement (fee rate, type de script, version de transaction) et surtout la **propriété commune**, qui y est encore plus forte : l'heuristique *common-input-ownership* (toutes les entrées d'une transaction appartiennent au même wallet), plus la détection de la sortie de change. C'est ce que payjoin et coinjoin cherchent à casser (partie 7).

## Partie 5 : adresses stealth (ERC-5564 / ERC-6538)

### La solution en bref
`scripts/stealth-solve.ts` écrit la dérivation avec les primitives secp256k1 d'`ethers`, sans dépendance ajoutée :
- **Envoi** : clé éphémère `r`, `S = r·K_view` (`computeSharedSecret` renvoie `04‖x‖y`, on hache les 64 octets `x‖y`), `s = keccak256(x‖y) mod n`, view tag = premier octet du hash, `P = K_spend + s·G` (`SigningKey.addPoints`), adresse stealth = adresse de `P`.
- **Réception** : pour chaque `Announcement`, `S = k_view·R`, on jette si le view tag ne correspond pas, sinon on recalcule `P` et on compare à l'adresse annoncée. La clé privée est `p = (k_spend + s) mod n`.
- Les clés stealth sont dans `~/.privacy101/stealth-keys.json` (`chmod 600`), jamais dans le repo.
- Vérification : `STEP=selftest` fait un aller-retour, rejette un inconnu et une clé éphémère invalide, et se croise dans les deux sens avec le code du bot (`scripts/lib/stealth.ts`), écrit seulement après ma propre dérivation.

### Le concept de confidentialité
Le destinataire publie une fois sa meta-address. Chaque envoyeur en dérive par ECDH une adresse neuve, que seul le détenteur de `k_view` peut reconnaître et seul celui de `k_spend` peut dépenser. Ce mécanisme cache **le destinataire**, pas l'envoyeur ni le montant. Il n'y a pas de preuve ZK, seulement du Diffie-Hellman sur courbe elliptique.

### Pièges
- Encodage du secret partagé : point non compressé sans le préfixe `04`, et non la seule coordonnée x ou le point compressé. C'est l'erreur la plus courante.
- Réduire `s` modulo `n` avant de calculer `s·G` et `k_spend + s`.
- Les annonces sont publiques et non authentifiées : le scanner doit tolérer les points invalides et les métadonnées vides (try/catch par annonce).
- Le RPC gratuit limite `eth_getLogs` à 10 blocs : le scan part du bloc de `ex2_requestPayment` et avance par tranches de 10.
- Envoi et annonce passent en deux transactions. Si l'annonce échoue, les fonds sont envoyés mais introuvables pour le bot.

### Résultats sur Sepolia
| Exercice | Statut | Transaction |
|---|---|---|
| 1 `registerKeys` + `ex1_registered` (2 pts) | validé | `0xccadc4b45f1af84f2ef648e661635e73fb6e37b4b597d2476a6a839f853c6984`, `0x27d11bfd08566405849ed3f424adb9432f550d31926b2af485fe8383dbeae237` |
| 2 `ex2_requestPayment` (3 pts) | en attente du bot du prof, puis `STEP=claim` | `0xd6ebb52416b453ae55894909579b4f5e999ec49c6adab2e1e97b12c964e05113` |
| 3 paiement au prof (3 pts) | envoyé, en attente du bot | fund `0x5fa12f45ff659c30384c9f14db182312c24324dbfb120ebaa482d4360ff9219c`, announce `0x278904325a594f997a6d36589e7d57cfb596982600643b5a612d9adf15836705` |

### Questions
1. **Sortir un ERC-20 sans financer l'adresse depuis un compte lié** : le token doit permettre une signature hors-chaîne (EIP-2612 `permit`, ou un transfert signé façon EIP-3009) ; un relayer soumet la transaction et paie le gas, éventuellement payé en tokens. Autre option : un compte abstrait (ERC-4337) avec un paymaster.
2. **Qui voit le lien ex2 ?** Tout le monde : ma signature `ex2_claim` est on-chain, et l'evaluator stocke le hash de l'adresse stealth ; n'importe qui peut hacher les adresses annoncées et comparer. Correctif : prouver en ZK « je contrôle une des adresses payées par le bot » avec un nullifier, comme Semaphore en partie 6, sans dire laquelle.
3. **Mon adresse dans les métadonnées de l'ex3** : un observateur apprend que j'ai envoyé 0,0001 ETH à une adresse stealth, et que l'annonce me crédite. Il n'apprend pas que le destinataire est le prof (sauf à recouper avec le bot) et ne peut pas relier cette adresse stealth à ses autres paiements.
4. **Coût du view tag** : il révèle 8 bits du hash du secret partagé, ce qui réduit la sécurité de l'ECDH de 128 à environ 124 bits. C'est négligeable, contre un scan environ 6 fois plus rapide (on écarte 255 annonces sur 256 après une multiplication et un hash).
5. **Comparaison avec Monero** : ERC-5564 reproduit les adresses stealth (le destinataire est caché). Il manque les signatures en anneau (l'envoyeur reste visible) et RingCT (le montant reste visible).
6. **Trouver son adresse stealth sans crypto (ex2)** : en partie 1 on a vu que tout est daté et relié. Juste après mon `ex2_requestPayment`, le bot (adresse connue) envoie de l'ETH à une adresse neuve et l'annonce : il suffit de regarder ses transactions juste après ma demande. Contre-mesure : payer par lots, avec des délais aléatoires, depuis des adresses variées ou via un relayer, et mêler les paiements de plusieurs étudiants.
7. **Silent payments (BIP 352)** : la « clé éphémère » est la somme des clés publiques des entrées de la transaction de l'envoyeur. Elle est déjà publique dans la transaction, donc aucune annonce n'est nécessaire.

## Partie 3 : Zcash testnet

### Mise en place
- `zcash-devtool` compilé depuis les sources (`cargo build --release --all-features`), wallet léger sur `testnet.zec.rocks`. Wallet et identité age dans `~/.privacy101/zcash/` (`chmod 700`), hors du repo.
- Adresse unifiée : `utest13pjex43wd24fcvzjwq0xyf20fgg7qx9x4y0j6jquw366ekdp49cgk2dynq7kkp62xcvh4cd2k2a7vudygkey89yu8lyhrwztgdqj2zvzm67qd3m9la0kzarf6ke9ltrs9uyqxx45c7rrztxn6vu40nlpe3383nf0wsj94pfp2ruvcauucgc2luvwv5ya27kr6ln2cef6z6hn67wsyr8`.
- Financement : 1 TAZ par le faucet, reçu dans le pool **Ironwood**, le nouveau pool shielded de NU7 que le README annonçait.

### Exercice 1 : ce que voit un observateur
Transaction `db0cd1e70cc974c297a67e93370bd58f058feca95c73bf2f6be9f8b493284e4e`, bloc 4636349. Les explorateurs web n'affichaient rien (404, ou page rendue côté client), donc j'ai lu la chaîne directement avec `zcash-devtool inspect --lookup` :
- version **V6**, branche de consensus **NU7** ;
- **2 actions shielded** (format Orchard) ;
- **aucune** entrée ni sortie transparente.

On ne voit **ni l'envoyeur, ni le montant, ni mon adresse, ni le memo**. Ce qui reste visible : qu'une transaction shielded a eu lieu, sa version, son nombre d'actions, sa taille, son bloc et sa date, et les frais. Le nombre d'actions est complété à au moins 2, ce qui cache aussi la présence ou non d'une sortie de change.

**Comparaison avec Monero** : la transaction Monero publie, pour chaque entrée, son anneau de 16 membres (dont 15 leurres) et sa key image, plus une clé publique à usage unique par sortie. Un observateur voit donc *parmi quelles sorties* se trouve la vraie dépense. Zcash ne publie aucun candidat, seulement un nullifier : l'ensemble d'anonymat est tout le pool. Les deux cachent les montants (Pedersen commitments et range proofs pour Monero, preuve ZK pour Zcash), et les deux publient les frais.

### Exercice 2 : memo noté (4 pts), en attente
Le README du cours, `upstream` compris, indique « no grading wallet exists yet » : il n'y a pas encore d'adresse de prof à qui envoyer le memo. Dès qu'elle existe, l'envoi suit le flux PCZT de la consigne, avec mon adresse étudiante en minuscules dans le memo : `zdt pczt create --address <adresse prof> --value 100000 --memo "0x526a28e84df2cc9e7ebc0cc5c846acde0fa548cf"`, puis prove, sign et send.

### Exercice 3 : viewing key
- La UFVK est exportée dans `~/.privacy101/zcash/ufvk.txt` (`chmod 600`). J'ai joué le rôle du camarade avec un second wallet, `init-fvk --birthday 4636229`.
- Ce wallet d'audit voit le paiement entrant de 1 TAZ (même txid). Il l'affiche comme « spendable » parce qu'il connaît les notes, mais il **ne peut pas dépenser** : une UFVK contient les clés pour *déchiffrer* entrées et sorties, pas la clé de dépense (`ask`) nécessaire pour signer.
- **Peut-il lire mon memo de l'exercice 2 ?** Oui : la *full* viewing key déchiffre aussi les sorties que j'envoie (via la clé `ovk`), memos compris. Une *incoming* viewing key (UIVK) ne verrait que ce que je reçois.

### Questions
1. **Opt-in contre obligatoire** : chez Zcash, l'ensemble d'anonymat n'est que la partie shielded du pool. Tout ce qui reste transparent, ou qui entre et ressort aussitôt, réduit cette foule et fournit des indices (montants, timing). Chez Monero, toute transaction est privée, donc tout le monde fait partie de la foule.
2. **Anneau contre pool entier** : l'anneau Monero est petit (16) et ses leurres peuvent être éliminés statistiquement (choix des leurres selon l'âge, sorties déjà dépensées ailleurs), mais il ne demande pas de cryptographie lourde. La dépense Zcash se cache parmi *toutes* les notes du pool, ce qui est bien plus fort, au prix de preuves ZK plus coûteuses à produire et d'un mécanisme plus complexe, historiquement avec un trusted setup pour Sapling. Orchard et Halo 2 n'en ont plus besoin.
3. **Le nullifier ne révèle pas la note dépensée** : il est calculé à partir de secrets de la note (la clé `nk` et des valeurs propres à la note) par une fonction pseudo-aléatoire. Sans ces secrets, on ne peut pas recalculer le nullifier d'une commitment de l'arbre pour les comparer. La preuve établit seulement qu'il correspond à *une* note de l'arbre.
4. **Accès pour un auditeur** : Zcash donne une viewing key (UFVK pour tout voir, UIVK pour les seules entrées), éventuellement limitée à un compte. Monero donne la view key privée, qui montre les entrées mais pas les dépenses, ou des preuves ponctuelles : `get_tx_proof` pour un paiement, `get_reserve_proof` pour un solde. Dans les deux cas, c'est le titulaire qui choisit de divulguer.

## Partie 2 : Monero stagenet

### Mise en place
- Monero CLI 0.18.5.4 (Homebrew). Wallet `~/.privacy101/monero/student`, seed et mot de passe hors du repo (`chmod 600`). Adresse principale `5BTqCfUdXmfACdRd61FjLr9PnCGURE59QCGPcNzmAMW1cdDSKssr7ASQneLi6h2a1QSFs25gVQ3aGJbraapBTvtUTM1UMHx`.
- Nœud : option B (nœud distant `node.monerodevs.org:38089`), piloté par `monero-wallet-rpc` lié à localhost. `monero-wallet-cli` redemande le mot de passe de façon interactive pour calculer les key images, ce qui bloque un usage scripté ; le RPC ne pose aucune question.
- Le nœud local (option A) ne synchronisait pas sur le réseau de l'école : chaque pair coupait la connexion juste après la demande de headers, signe d'un filtrage du P2P. Depuis un partage de connexion, la sync démarre. Elle n'est pas terminée, donc le minage n'est pas fait.

### Pièges
- Un wallet créé hors ligne doit avoir une hauteur de départ de scan récente, sinon le premier `refresh` scanne toute la chaîne (2,25 M blocs).
- Les fonds reçus ne se dépensent qu'après 10 blocs. Ici, le premier versement du faucet (0,01 XMR) ne couvrait pas 0,01 + frais.
- `get_tx_proof` échoue juste après l'envoi tant que le nœud ne voit pas la transaction : il faut réessayer.

### Exercice 2 : ce que voit un observateur
Ma transaction `5264c402771f15117db174351fd71b26086fdd45fe71b9ef8b4a2abef27f6a19` (bloc 2253168), décodée depuis le nœud (`get_transactions`, `decode_as_json`) : version 2, RingCT type 6, 2 entrées, 2 sorties, frais 0,00004388 XMR.
1. **Montant** : le champ `amount` vaut 0 partout. À la place, il y a des engagements de Pedersen (`outPk`) et une range proof (Bulletproofs+), qui prouve que chaque montant est positif sans le révéler.
2. **Adresse du destinataire** : elle n'apparaît nulle part. Chaque sortie porte une clé publique à usage unique, dérivée de l'adresse du destinataire et d'une clé de transaction placée dans `extra` (adresse stealth).
3. **Anneau** : **16 membres** par entrée, dont 15 leurres. Rien dans la transaction ne dit lequel est réellement dépensé.
4. **Key image** : une valeur unique par sortie dépensée, déterministe et impossible à relier à elle sans la clé privée. Réutilisée, elle trahit une double dépense : le réseau refuse toute transaction dont une key image est déjà connue.
5. **Ce qui fuit encore** : les frais, la taille, le nombre d'entrées et de sorties (ici 2 et 2 : paiement plus change), le moment de la transaction, et l'âge des membres de l'anneau. La vraie dépense est souvent la plus récente, d'où l'importance de la distribution des leurres. Avec un nœud distant, l'opérateur voit aussi mon IP et la transaction que je soumets.

### Exercice 3 : wallet en lecture seule
Avec l'adresse et la **view key privée**, un tiers voit toutes mes entrées. Il ne voit pas de façon fiable ce que je dépense : il faudrait savoir quelles key images sont les miennes, et leur calcul demande la clé de dépense. Il voit donc un solde reçu, pas un solde net. Exercice non fait à deux, faute de camarade.

### Exercice 4 : preuve de paiement (5 pts, en attente du grader)
- Paiement de 0,01 XMR à l'adresse de notation du README : `5264c402771f15117db174351fd71b26086fdd45fe71b9ef8b4a2abef27f6a19`.
- `get_tx_proof` avec le message `0x526a28e84df2cc9e7ebc0cc5c846acde0fa548cf` donne une preuve `OutProofV2…`. `check_tx_proof` renvoie `good: true, received: 0.01` ; **avec un seul caractère du message changé : `good: false`**. La preuve est donc liée à mon adresse étudiante : un camarade qui la soumettrait depuis son adresse échouerait, car le grader vérifie avec l'adresse de l'appelant comme message.
- Soumission `ex_moneroProof` sur Sepolia : `0x27d4d866d4087e0ec58f2a5ea842a3cdbebc6b595d1a6ed45feecedc4359dfd7`.
- Réserve : le README précise que l'adresse de notation est celle du dry run. Si le prof l'a remplacée sans mettre à jour le README, il faudra refaire le paiement vers la nouvelle.

### Minage : non fait
Le nœud local n'est pas synchronisé, et le minage est optionnel. Questions, avec la difficulté stagenet du README (environ 9,4 M) :
1. **Temps attendu** : difficulté / hashrate. À 2 000 H/s, 9,4·10⁶ / 2 000 ≈ 4 700 s, soit environ 1 h 20.
2. **Mainnet** : la difficulté est de l'ordre de 10¹¹ à 10¹², soit plusieurs années pour un laptop. D'où les pools : on mutualise le hashrate pour lisser la récompense.
3. **Coinbase** : l'adresse du mineur n'apparaît pas (sortie à usage unique, comme toute sortie), mais le **montant est en clair**, car il doit être vérifiable par tous (émission plus frais), et il est bloqué 60 blocs.
4. **Ce que révèle un solo** : son IP aux pairs de son nœud quand il publie un bloc ; rien de son adresse. Un pool connaît l'adresse et le hashrate de chacun.
5. **RandomX pour CPU** : il résiste aux ASIC, donc le minage reste réparti entre des machines ordinaires au lieu de se concentrer chez quelques industriels. C'est meilleur pour la décentralisation et contre la censure.

## Partie 7 : Bitcoin signet

### Mise en place
- Bitcoin Core **31.2** (binaire officiel arm64, hash vérifié), et non la 32.x de Homebrew : payjoin-cli 1.0.0 ne gère pas les PSBT version 2 que la 32.x crée par défaut. Nœud pruned avec `bitcoin-signet.conf`. payjoin-cli 1.0.0 installé avec `cargo install --locked`.
- Wallets `sender` (`tb1qcl0sf9kxw59w0cnrhmsrx8napkvralzjtmgh8r`) et `receiver` (`tb1qhatcgzzd5pyfeu7fevumgmy00hf0ugfxwqrx9r`), créés **après** le démarrage du nœud : un nœud pruned ne peut pas rescanner un historique ancien.
- Sections A (payjoin) et B (coinjoin) : voir plus bas, selon les fonds obtenus du faucet.

### Section C : silent payments (BIP 352)
1. **Ce qui joue le rôle de la clé éphémère** : la somme des clés publiques des entrées de la transaction de l'envoyeur, pondérée par un hash des outpoints (`input_hash`). L'envoyeur calcule le secret ECDH avec la somme de ses clés privées d'entrée et la clé de scan du destinataire. Ces clés publiques sont déjà dans la transaction : aucune annonce n'est nécessaire.
2. **Ce que doit faire le destinataire** : pour **chaque** transaction candidate (au moins une sortie taproot et des entrées éligibles), il somme les clés publiques des entrées, fait une multiplication ECDH avec sa clé de scan, dérive les sorties attendues et les compare. C'est cher pour un wallet léger : il doit récupérer les données d'entrée de toutes les transactions, pas seulement les siennes, sans filtre type view tag par sortie. D'où des serveurs d'« indexation » (tweaks précalculés par bloc), qui recréent un tiers à qui l'on révèle quels blocs on télécharge.
3. **Wallets qui le supportent (fin 2026)** : pas dans un wallet Bitcoin Core publié. Plusieurs wallets mobiles et de bureau l'ont implémenté (envoi et parfois réception), par exemple Cake Wallet, BlueWallet et Silentium. Liste à vérifier sur silentpayments.xyz avant de la donner en séance.

### Questions de synthèse
1. **Utilisé une seule fois, lequel aide ?** Le **payjoin** : une seule transaction suffit à rendre fausse l'heuristique common-input-ownership et à cacher le montant payé. Une coinjoin isolée donne un petit anonymity set, et le change ou la réutilisation ultérieure le détruisent facilement.
2. **Comment Monero et Zcash évitent l'interactivité** : la confidentialité est dans le protocole. Monero prend ses leurres dans la chaîne sans demander l'accord de personne ; Zcash prouve en ZK l'appartenance à toutes les notes du pool. Pas besoin d'autres utilisateurs en ligne au moment de transacter.
3. **Montants cachés ailleurs dans le workshop** : Monero (RingCT, engagements de Pedersen et range proofs Bulletproofs+) et Zcash (notes chiffrées, value commitments et preuve ZK d'équilibre). La partie 8 cache le lien plutôt que le montant (dénomination fixe), et Privacy Pools (partie 4) laisse le montant de retrait public.

## Partie 4 : Privacy Pools (v2, testnet Sepolia)

### Parcours dans l'app (étapes 1 à 7) : à faire
À faire dans `testnet.privacypools.com` avec un wallet de navigateur connecté à l'adresse étudiante : dépôt, attente de l'ASP, transfert privé, retrait via relayer vers une adresse neuve, ragequit. Les hashes et réponses seront ajoutés ensuite.

### Lecture des contrats
Sources lues : `0xbow-io/privacy-pools-v2-monorepo` (branche `main`) et `privacy-pools-website-v2`. Adresses Sepolia (déploiement « V9 ») : Entrypoint `0xEB3e3961008952348445513e418ad6F43C23ca9a`, PoolVault `0x09b94d3127019298757A6ceeB7911922085f7C01`, ASPRegistry `0x35D29EFDCf067599ab4A53cf40229477f0b1cA9c`, relay utilisé par l'app `0x7430cc030d7eb8C83E76cD983996982C8C054204`. Vérifié on-chain : les trois premiers sont des proxies ERC-1967 (slot d'implémentation renseigné), le relay n'en est pas un.

1. **Dépôt** : `Entrypoint.deposit(DepositProof, NoteData, aspCiphertext)`, puis `PoolVault.deposit`. Vérifications :
   - asset activé, et `value >= minAmount` (pas de plafond vu) ;
   - frais de vetting en points de base, avec en ETH `msg.value == value + fee` ;
   - `PoolVault` accessible au seul Entrypoint (`DEPOSITOR_ROLE`), et pas en pause ;
   - preuve de dépôt valide, avec un `context` lié à la note chiffrée ;
   - commitment jamais utilisé, et arbre non plein (2^22 feuilles).
2. **Dépense privée** : `PoolVault.transact`, avec un vérifieur Groth16 par forme n entrées × m sorties. Entrées publiques, dans l'ordre :
   - les **nullifiers** des notes dépensées ;
   - les commitments des nouvelles notes ;
   - la **racine du state tree**, parmi les 16 dernières ;
   - la racine du Keystore, spécifique à v2 ;
   - la **racine ASP**, qui doit être égale à `latestASPRoot()` : seule la dernière est acceptée ;
   - `amountOut` (**valeur retirée**, 0 pour un transfert interne) et `tokenIdOut` ;
   - `context = keccak256(transactParams, noteData) mod p`, qui engage le relay (`processor`), le **destinataire**, le destinataire des frais et le montant des frais.

   Les profondeurs d'arbre sont fixées dans le circuit et ne sont pas des entrées publiques. En v1, l'ordre était `[newCommitment, nullifier, withdrawnValue, stateRoot, stateDepth, ASPRoot, ASPDepth, context]`.
3. **Destinataire engagé dans la preuve** : sans cela, le relayer, ou quiconque voit la preuve dans le mempool, remplacerait le destinataire ou gonflerait les frais en gardant une preuve valide. Avec le `context`, toute modification donne `ProofContextMismatch`. Le relayer ne peut que **censurer**, pas détourner. C'est le même principe que `recipient`, `relayer` et `fee` en entrées publiques dans ma partie 8.
4. **Racine ASP** : tableau `associationSets {root, ipfsCID}` dans `ASPRegistry`, mis à jour par `updateASPRoot`, réservé au `POSTMAN_ROLE` (`0x723a43064e73Bcf46cf7d9b8506C400Df8ac878b` sur Sepolia selon la config du repo). Ce rôle est administré par un multisig d'opérations hors timelock.
5. **Upgradeabilité** : Entrypoint, PoolVault, ASPRegistry et Keystore sont des **proxies UUPS**. `UPGRADER_ROLE` et `DEFAULT_ADMIN_ROLE` sont détenus par un Safe 2-sur-3 (« Canon Guard »), qui peut aussi changer les vérifieurs sans upgrade.
   - **Upgrade malveillant possible** : vider la trésorerie, accepter de fausses preuves, désactiver le ragequit.
   - **Délai** : aucun timelock dans le code des contrats. Il est porté par le Canon Guard externe (sur Sepolia, 1 h « court » et 7 jours « long » selon la config).
   - **Non vérifié** : quel délai s'applique à un upgrade, et ce que permet le mode d'urgence. La pause bloque `deposit` et `transact`, mais pas `ragequit`.

### Questions
1. **Hypothèses de confiance** :
   - *Bloquer un retrait privé* : l'ASP (il n'approuve pas ou retire le label, et seule la dernière racine compte), le relayer (refus, contournable en soumettant soi-même, au prix d'un lien de gas), l'admin (pause, vérifieurs, upgrade).
   - *Voler* : seul l'admin upgrader, via un upgrade ou un faux vérifieur.
   - *Désanonymiser* : personne par le protocole. En revanche, l'ASP voit les dépôts, le relayer voit IP, heure et destinataire, et montants et timing sont publics.
   - Monero et Zcash n'ont ni admin ni ASP. Leurs risques sont un bug de circuit ou un setup compromis, qui permettraient l'inflation, et la censure temporaire par les mineurs.
2. **Ce qui empêche l'ASP de geler les fonds** : le **ragequit**. `PoolVault.ragequit` vérifie que l'appelant est le propriétaire, que la note existe et n'est pas dépensée, et que la preuve est valide, mais ne regarde **pas** la racine ASP et n'est pas soumis à la pause. Les fonds repartent en clair vers le déposant. Limite : ce mécanisme dépend toujours du code et des vérifieurs contrôlés par l'admin.
3. **Montants arbitraires** : un montant atypique, ou un retrait égal au dépôt, crée une empreinte, comme dans l'exercice 2 de la partie 1, que le timing renforce. Les **retraits partiels** (avec une note de change) permettent de sortir des montants ronds et différents, en plusieurs fois. Les **transferts internes** ne révèlent ni montant, ni asset, ni destinataire : la valeur change de main sans quitter le pool, et le pool v2 est multi-asset, donc un seul ensemble d'anonymat couvre tous les tokens.
4. **Anonymity set** : c'est « les dépôts **approuvés** dans la dernière racine ASP, pas encore entièrement retirés, de solde suffisant et antérieurs au retrait », et non « tous les dépôts ». La différence compte : un ASP restrictif, peu d'utilisateurs ou beaucoup de retraits complets réduisent la foule, parfois à une poignée de candidats. C'est le prix de la conformité, comme dans le bonus de ma partie 8.
