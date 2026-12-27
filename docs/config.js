/*
 * Configuration facultative du tableau de bord.
 *
 * Par défaut, l’URL des données est détectée automatiquement :
 *   https://<proprietaire>.github.io/<depot>/  ->  https://raw.githubusercontent.com/<proprietaire>/<depot>/data
 *   http://localhost:4173/ (npm run preview)   ->  /data
 *
 * À renseigner uniquement si le site est servi depuis un domaine personnalisé
 * (ou si vous voulez pointer vers un autre dépôt) :
 *
 *   window.PARC_MONITORING = {
 *     dataBaseUrl: "https://raw.githubusercontent.com/<proprietaire>/<depot>/data",
 *   };
 */
window.PARC_MONITORING = {
  dataBaseUrl: "",
};
