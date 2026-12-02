# Configuration du service OpenFisca (double calcul de la paie), utilisé par « openfisca serve -f »
# Un seul processus (environ 400 Mo de mémoire), joignable uniquement depuis le serveur lui-même.
bind = '127.0.0.1:5055'
workers = 1
timeout = 180
preload_app = True
