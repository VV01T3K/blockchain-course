// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title AssetRegistry
/// @notice Registry of unique digital assets. Each asset has an owner and a
/// status. The issuer creates assets; only the current owner can transfer or
/// redeem one. A redeemed asset can never be transferred or redeemed again.
contract AssetRegistry {
    enum Status {
        NONE, // the asset does not exist
        ACTIVE,
        REDEEMED
    }

    enum OperationType {
        ISSUE,
        TRANSFER,
        REDEEM
    }

    struct Asset {
        address owner;
        Status status;
        string label;
    }

    /// @notice One entry of an asset's history.
    /// @dev `from` is the zero address for ISSUE. `to` is the zero address for
    /// REDEEM. `opId` is unique across the whole registry.
    struct Operation {
        uint256 opId;
        OperationType opType;
        bytes16 assetId;
        address from;
        address to;
        uint64 timestamp;
    }

    /// @notice The only account allowed to issue assets.
    address public immutable issuer;

    /// @notice Total number of operations recorded. The next operation gets
    /// `opId = operationCount + 1`.
    uint256 public operationCount;

    mapping(bytes16 assetId => Asset) private _assets;
    bytes16[] private _assetIds;
    mapping(bytes16 assetId => Operation[]) private _history;

    event Issued(uint256 indexed opId, bytes16 indexed assetId, address indexed to, string label);
    event Transferred(uint256 indexed opId, bytes16 indexed assetId, address indexed from, address to);
    event Redeemed(uint256 indexed opId, bytes16 indexed assetId, address indexed owner);

    error NotIssuer(address caller);
    error AssetAlreadyExists(bytes16 assetId);
    error AssetNotFound(bytes16 assetId);
    error NotOwner(bytes16 assetId, address caller);
    error AssetNotActive(bytes16 assetId);
    error InvalidRecipient();

    constructor() {
        issuer = msg.sender;
    }

    /// @notice Create a new ACTIVE asset owned by `to`.
    /// @param assetId UUID chosen by the caller; must not be in use.
    function issue(bytes16 assetId, address to, string calldata label) external {
        if (msg.sender != issuer) revert NotIssuer(msg.sender);
        if (to == address(0)) revert InvalidRecipient();
        if (_assets[assetId].status != Status.NONE) revert AssetAlreadyExists(assetId);

        _assets[assetId] = Asset({owner: to, status: Status.ACTIVE, label: label});
        _assetIds.push(assetId);

        uint256 opId = _record(OperationType.ISSUE, assetId, address(0), to);
        emit Issued(opId, assetId, to, label);
    }

    /// @notice Hand an ACTIVE asset over to `to`. Only the current owner may call.
    function transfer(bytes16 assetId, address to) external {
        Asset storage asset = _requireActiveOwnedBySender(assetId);
        if (to == address(0)) revert InvalidRecipient();

        asset.owner = to;

        uint256 opId = _record(OperationType.TRANSFER, assetId, msg.sender, to);
        emit Transferred(opId, assetId, msg.sender, to);
    }

    /// @notice Use up an ACTIVE asset. Only the current owner may call. The
    /// owner stays recorded; the asset becomes permanently REDEEMED.
    function redeem(bytes16 assetId) external {
        Asset storage asset = _requireActiveOwnedBySender(assetId);

        asset.status = Status.REDEEMED;

        uint256 opId = _record(OperationType.REDEEM, assetId, msg.sender, address(0));
        emit Redeemed(opId, assetId, msg.sender);
    }

    /// @notice Current state of an asset. Reverts if it does not exist.
    function getAsset(bytes16 assetId) external view returns (Asset memory) {
        Asset storage asset = _assets[assetId];
        if (asset.status == Status.NONE) revert AssetNotFound(assetId);
        return asset;
    }

    /// @notice Current owner of an asset. Reverts if it does not exist.
    function ownerOf(bytes16 assetId) external view returns (address) {
        Asset storage asset = _assets[assetId];
        if (asset.status == Status.NONE) revert AssetNotFound(assetId);
        return asset.owner;
    }

    /// @notice Status of an asset; NONE if it does not exist.
    function statusOf(bytes16 assetId) external view returns (Status) {
        return _assets[assetId].status;
    }

    /// @notice Number of assets ever issued.
    function assetCount() external view returns (uint256) {
        return _assetIds.length;
    }

    /// @notice Every asset with its id, in the order they were issued.
    function getAllAssets() external view returns (bytes16[] memory ids, Asset[] memory assets) {
        ids = _assetIds;
        assets = new Asset[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            assets[i] = _assets[ids[i]];
        }
    }

    /// @notice Full history of an asset, oldest operation first.
    function getHistory(bytes16 assetId) external view returns (Operation[] memory) {
        return _history[assetId];
    }

    function _requireActiveOwnedBySender(bytes16 assetId) private view returns (Asset storage asset) {
        asset = _assets[assetId];
        if (asset.status == Status.NONE) revert AssetNotFound(assetId);
        if (asset.owner != msg.sender) revert NotOwner(assetId, msg.sender);
        if (asset.status != Status.ACTIVE) revert AssetNotActive(assetId);
    }

    function _record(OperationType opType, bytes16 assetId, address from, address to) private returns (uint256 opId) {
        opId = ++operationCount;
        _history[assetId].push(
            Operation({
                opId: opId,
                opType: opType,
                assetId: assetId,
                from: from,
                to: to,
                timestamp: uint64(block.timestamp)
            })
        );
    }
}
