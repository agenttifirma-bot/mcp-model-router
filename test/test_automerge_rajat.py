import importlib.util
import os
import pathlib
import subprocess
import sys
import unittest

_POLKU = pathlib.Path(__file__).resolve().parent.parent / "tools" / "automerge.py"
_spec = importlib.util.spec_from_file_location("automerge_rajat_under_test", _POLKU)
am = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(am)

SHA = "a" * 40
PR = {"draft": False, "head_repo": "o/r", "base_repo": "o/r", "labels": [], "author": "tonyweckstrom1987",
      "head_ref": "korjaus/x", "base_ref": "main", "head_sha": SHA}


def tied(nimi, changes=5, patch="@@ -1 +1 @@\n-a\n+b", **lisa):
    d = {"filename": nimi, "status": "modified", "changes": changes, "patch": patch}
    d.update(lisa)
    return d


class PalomuuriJaSalaisuusHaaratTesti(unittest.TestCase):
    def test_palomuurin_kaikki_nimivaihtoehdot(self):
        for polku in ("isanta/ufw.rules", "iptables-save.txt", "x/firewall.sh", "NFTABLES.conf", "a/UFW/b.txt"):
            self.assertEqual(am.rajattu("r", polku), "palomuuri", polku)

    def test_salaisuuden_muut_haarat(self):
        for polku in ("a/credentials.json", "Credential.txt", "x/private_key.txt", "x/privatekey.txt",
                      "ssh/host.key", "certs/ca.pem", "secrets/x.txt", "a/my_secret.md", "tokens.md"):
            self.assertEqual(am.rajattu("r", polku), "salaisuudet", polku)

    def test_pem_ja_key_vain_paatteena(self):
        self.assertIsNone(am.rajattu("r", "docs/pem-muistio.md"))
        self.assertIsNone(am.rajattu("r", "docs/keyboard.md"))

    def test_env_vain_tiedostonimen_alussa(self):
        self.assertEqual(am.rajattu("r", ".env"), "salaisuudet")
        self.assertEqual(am.rajattu("r", "a/.env.prod"), "salaisuudet")
        self.assertIsNone(am.rajattu("r", "a/dotenv.md"))

    def test_action_yaml_ja_dist_vain_juuressa(self):
        for polku in ("action.yaml", "action.yml", "dist/cli.js"):
            self.assertEqual(am.rajattu("r", polku), "julkaistu Action", polku)
        for polku in ("sub/action.yml", "docs/dist/x.md", "distribuutio.md"):
            self.assertIsNone(am.rajattu("r", polku), polku)

    def test_sudoers_ja_asennusskripti(self):
        for polku in ("sudoers", "etc/sudoers.d", "x/asenna-kayttaja.sh"):
            self.assertEqual(am.rajattu("r", polku), "oikeudet", polku)

    def test_rajat_ja_config_vain_koko_tiedostonimena(self):
        for polku in ("rajat.py", "src/config.py"):
            self.assertEqual(am.rajattu("r", polku), "kulukatot ja rajat", polku)
        for polku in ("rajat.pyc", "src/myconfig.py", "src/rajat2.py"):
            self.assertIsNone(am.rajattu("r", polku), polku)

    def test_ensimmainen_osuva_luokka_voittaa(self):
        self.assertEqual(am.rajattu("r", ".github/secrets.md"), "tyonkulut (.github)")
        self.assertEqual(am.rajattu("kauppatiimi", "config.py"), "kulukatot ja rajat")


class PolkuHaaratTesti(unittest.TestCase):
    def test_ylahakemistoviittaukset(self):
        for polku in ("a/../b.py", "a/..", "..", "../b.py", "/abs.py"):
            self.assertEqual(am.rajattu("r", polku), "polku", polku)

    def test_pisteella_alkavat_nimet_eivat_ole_ylahakemisto(self):
        for polku in ("a/..b.py", "a/b..py", "...x"):
            self.assertIsNone(am.rajattu("r", polku), polku)

    def test_rivinvaihto_tai_tabulaattori_polussa(self):
        for polku in ("a.py\n", "a\tb.py", "a.py\x00"):
            self.assertEqual(am.rajattu("r", polku), "polku", polku)

    def test_sallitut_erikoismerkit(self):
        for polku in ("@scope/pkg+x.js", "a-b_c.d/e.txt"):
            self.assertIsNone(am.rajattu("r", polku), polku)

    def test_scandit_ja_unicode_ei_kelpaa(self):
        for polku in ("docs/käsikirja.md", "日本.md"):
            self.assertEqual(am.rajattu("r", polku), "polku", polku)


class RajaArvotTesti(unittest.TestCase):
    def test_tiedostomaaran_raja_on_sallittu_ja_ylitys_ei(self):
        rajalla = [tied("a%d.py" % i, changes=1) for i in range(am.MAX_TIEDOSTOA)]
        self.assertEqual(am.rakenne_syyt(PR, rajalla), [])
        self.assertEqual(am.rakenne_syyt(PR, rajalla + [tied("yli.py", changes=1)]),
                         ["liian monta tiedostoa (%d)" % (am.MAX_TIEDOSTOA + 1)])

    def test_rivimaaran_raja_on_sallittu(self):
        self.assertEqual(am.rakenne_syyt(PR, [tied("a.py", changes=am.MAX_RIVEJA)]), [])

    def test_ei_tiedostoja_ei_anna_muita_syita(self):
        self.assertEqual(am.rakenne_syyt(PR, []), ["ei tiedostoja"])

    def test_syyjarjestys(self):
        pr = dict(PR, draft=True, base_ref="kehitys", labels=["ei-automerge"])
        self.assertEqual(am.rakenne_syyt(pr, [tied("a.py")]),
                         ["luonnos", "base ei ole main eika master", "tunniste ei-automerge"])

    def test_forkin_syyt_tulevat_ennen_tiedostosyita(self):
        pr = dict(PR, head_repo="muu/r", author="joku")
        syyt = am.rakenne_syyt(pr, [])
        self.assertEqual(syyt[0], "forkista vain botin PR")
        self.assertEqual(syyt[-1], "ei tiedostoja")

    def test_sama_repo_haara_ei_vaadi_botin_haaranimea(self):
        self.assertEqual(am.rakenne_syyt(dict(PR, head_ref="mika-vain"), [tied("a.py")]), [])


class LisatytRivitJaOsoitteetTesti(unittest.TestCase):
    def test_osoite_ja_puuttuva_patch_samassa_prssa_antavat_kumpikin_syyn(self):
        osoite = "@@ -0,0 +1 @@\n+host = '10." + "1.2.3'"
        syyt = am.rakenne_syyt(PR, [tied("a.py", patch=osoite), tied("b.bin", patch=None)])
        self.assertEqual(syyt, ["lisatylla rivilla yksityinen osoite tai tailnet-nimi: a.py",
                                "patch puuttuu (binaari tai liian suuri): b.bin"])

    def test_julkiset_osoitteet_eivat_esta(self):
        for osoite in ("8.8.8.8", "172." + "15.0.1", "172." + "32.0.1", "100." + "63.1.1", "100." + "128.1.1",
                       "11." + "0.0.1", "192." + "169.1.1"):
            patch = "@@ -0,0 +1 @@\n+ip = '%s'" % osoite
            self.assertEqual(am.rakenne_syyt(PR, [tied("a.py", patch=patch)]), [], osoite)

    def test_ts_net_nimi_ilman_aliverkkoa_ei_laukea(self):
        self.assertEqual(am.rakenne_syyt(PR, [tied("a.md", patch="@@ -0,0 +1 @@\n+katso ts" + ".net")]), [])

    def test_useampi_lisattu_rivi_yksi_syy_per_tiedosto(self):
        patch = "@@ -0,0 +2 @@\n+a = '192." + "168.0.1'\n+b = '10." + "0.0.1'"
        self.assertEqual(am.rakenne_syyt(PR, [tied("a.py", patch=patch)]),
                         ["lisatylla rivilla yksityinen osoite tai tailnet-nimi: a.py"])

    def test_rivi_joka_alkaa_kolmella_plussalla_ohitetaan(self):
        self.assertEqual(am._lisatyt_rivit("+++ b/x\n++x\n+y"), ["+x", "y"])


class MainSkriptinaTesti(unittest.TestCase):
    def aja_skripti(self, **ymparisto):
        env = {k: v for k, v in os.environ.items() if k not in ("GITHUB_REPOSITORY", "PR_NUMBER", "GITHUB_STEP_SUMMARY")}
        env.update(ymparisto)
        return subprocess.run([sys.executable, "-I", "-B", str(_POLKU)], env=env, capture_output=True, text=True,
                              timeout=30)

    def test_virheellinen_ymparisto_poistuu_koodilla_2(self):
        r = self.aja_skripti(GITHUB_REPOSITORY="ei-kelpaa", PR_NUMBER="7")
        self.assertEqual(r.returncode, 2)
        self.assertIn("virheellinen GITHUB_REPOSITORY tai PR_NUMBER", r.stdout)

    def test_puuttuva_ymparisto_poistuu_koodilla_2(self):
        r = self.aja_skripti()
        self.assertEqual(r.returncode, 2)

    def test_komentoinjektio_prnumerossa_estetaan(self):
        r = self.aja_skripti(GITHUB_REPOSITORY="o/r", PR_NUMBER="7 --admin")
        self.assertEqual(r.returncode, 2)


if __name__ == "__main__":
    unittest.main()
