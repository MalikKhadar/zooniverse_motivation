#!/bin/bash
# For a university cluster that uses Slurm. Partition, account and module names
# differ between clusters, so check yours and add them here.
#SBATCH --job-name=second-look
#SBATCH --gres=gpu:1
#SBATCH --cpus-per-task=4
#SBATCH --mem=16G
#SBATCH --time=02:00:00
#SBATCH --output=%x-%j.log

# Once, on a login node (compute nodes often have no internet):
#   python3 -m venv ~/second-look-env && source ~/second-look-env/bin/activate
#   pip install torch torchvision timm scikit-learn pandas matplotlib
#   python -c "import timm; [timm.create_model(f'hf_hub:mwalmsley/zoobot-encoder-convnext_{s}', pretrained=True) for s in ('nano', 'tiny')]"
# Then, from the folder holding train.py and second_look_data/:
#   sbatch train.slurm --out results/nano-top2 --unfreeze 2

source ~/second-look-env/bin/activate
export HF_HUB_OFFLINE=1
python train.py --data second_look_data --workers 4 "$@"
