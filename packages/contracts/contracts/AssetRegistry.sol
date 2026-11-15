// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

contract AssetRegistry {
    enum Status {
        NONE,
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

    struct Operation {
        uint256 opId;
        OperationType opType;
        bytes16 assetId;
        address from;
        address to;
        uint64 timestamp;
    }

    address public immutable issuer;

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

    function issue(bytes16 assetId, address to, string calldata label) external {
        if (msg.sender != issuer) revert NotIssuer(msg.sender);
        if (to == address(0)) revert InvalidRecipient();
        if (_assets[assetId].status != Status.NONE) revert AssetAlreadyExists(assetId);

        _assets[assetId] = Asset({owner: to, status: Status.ACTIVE, label: label});
        _assetIds.push(assetId);

        uint256 opId = _record(OperationType.ISSUE, assetId, address(0), to);
        emit Issued(opId, assetId, to, label);
    }

    function transfer(bytes16 assetId, address to) external {
        Asset storage asset = _requireActiveOwnedBySender(assetId);
        if (to == address(0)) revert InvalidRecipient();

        asset.owner = to;

        uint256 opId = _record(OperationType.TRANSFER, assetId, msg.sender, to);
        emit Transferred(opId, assetId, msg.sender, to);
    }

    function redeem(bytes16 assetId) external {
        Asset storage asset = _requireActiveOwnedBySender(assetId);

        asset.status = Status.REDEEMED;

        uint256 opId = _record(OperationType.REDEEM, assetId, msg.sender, address(0));
        emit Redeemed(opId, assetId, msg.sender);
    }

    function getAsset(bytes16 assetId) external view returns (Asset memory) {
        Asset storage asset = _assets[assetId];
        if (asset.status == Status.NONE) revert AssetNotFound(assetId);
        return asset;
    }

    function ownerOf(bytes16 assetId) external view returns (address) {
        Asset storage asset = _assets[assetId];
        if (asset.status == Status.NONE) revert AssetNotFound(assetId);
        return asset.owner;
    }

    function statusOf(bytes16 assetId) external view returns (Status) {
        return _assets[assetId].status;
    }

    function assetCount() external view returns (uint256) {
        return _assetIds.length;
    }

    function getAllAssets() external view returns (bytes16[] memory ids, Asset[] memory assets) {
        ids = _assetIds;
        assets = new Asset[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            assets[i] = _assets[ids[i]];
        }
    }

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
